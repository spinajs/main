import { expect } from 'chai';
import 'mocha';
import { inspect } from 'node:util';
import { ConsentRequired, ProviderAccessToken } from '@spinajs/authn-oidc';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { ClientSecretGraphTokenSource, DelegatedGraphTokenSource, GraphClient } from '../src/index.js';
import { FakeGraphTransport } from '../src/testing/index.js';

const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const APP = { tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' };

function providerTokens() {
  const asked: unknown[] = [];
  const dropped: ProviderAccessToken[] = [];
  let n = 0;
  return {
    asked,
    dropped,
    accessToken: async (identity: IdentityRef, provider: string, scopes?: readonly string[]) => (asked.push([identity, provider, scopes]), new ProviderAccessToken(`t${++n}`, provider, scopes ?? [], null, n)),
    dropAccessToken: async (_identity: IdentityRef, _provider: string, token: ProviderAccessToken) => void dropped.push(token),
    consentUrl: (provider: string, scopes: readonly string[]) => `/auth/oidc/${provider}/consent?scopes=${encodeURIComponent(scopes.join(' '))}`,
  };
}

describe('msgraph: token sources', () => {
  it('delegated asks ProviderTokens for exactly the scopes of the request', async () => {
    const tokens = providerTokens();
    const src = new DelegatedGraphTokenSource(tokens, ALICE, 'corp');
    expect(await src.token(['Files.Read'])).to.eq('t1');
    expect(tokens.asked).to.deep.eq([[ALICE, 'corp', ['Files.Read']]]);
  });

  it('delegated forget drops exactly the token it handed out last, once', async () => {
    const tokens = providerTokens();
    const src = new DelegatedGraphTokenSource(tokens, ALICE, 'corp');
    await src.forget();
    expect(tokens.dropped).to.deep.eq([]);
    await src.token(['Files.Read']);
    await src.forget();
    await src.forget();
    expect(tokens.dropped.map((t) => t.version)).to.deep.eq([1]);
    expect(await src.token(['Files.Read'])).to.eq('t2');
  });

  it('two parallel requests refused once both succeed, over one refresh', async () => {
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let stored: number | null = 1;
    let refreshed = 0;
    const tokens = {
      ...providerTokens(),
      accessToken: async (_identity: IdentityRef, provider: string) => {
        await pause(1);
        if (stored === null) stored = ++refreshed + 1;
        return new ProviderAccessToken(`t${stored}`, provider, [], null, stored);
      },
      dropAccessToken: async (_identity: IdentityRef, _provider: string, token: ProviderAccessToken) => {
        await pause(10);
        if (stored === token.version) stored = null;
      },
    };
    const t = new FakeGraphTransport().on('GET', 'https://graph.microsoft.com/v1.0/me', async (req) => {
      // Both requests hold t1 before either is refused.
      await pause(5);
      return req.headers.authorization === 'Bearer t1' ? { status: 401 } : { json: { ok: true } };
    });
    const c = new GraphClient({ transport: t, tokens: new DelegatedGraphTokenSource(tokens, ALICE, 'corp') });
    const get = () => c.json({ method: 'GET', path: '/me', scopes: ['User.Read'] });
    expect(await Promise.all([get(), get()])).to.deep.eq([{ ok: true }, { ok: true }]);
    expect(t.requests.map((r) => r.headers.authorization)).to.deep.eq(['Bearer t1', 'Bearer t1', 'Bearer t2', 'Bearer t2']);
    expect(refreshed).to.eq(1);
  });

  it('delegated forget tries again after a drop that failed, without a token() call in between', async () => {
    const down = new Error('store down');
    const dropped: (number | null)[] = [];
    const tokens = {
      ...providerTokens(),
      dropAccessToken: async (_identity: IdentityRef, _provider: string, token: ProviderAccessToken) => {
        dropped.push(token.version);
        if (dropped.length === 1) throw down;
      },
    };
    const src = new DelegatedGraphTokenSource(tokens, ALICE, 'corp');
    await src.token(['Files.Read']);
    // Refused in parallel: one drop, and both hear that it failed.
    expect(await Promise.allSettled([src.forget(), src.forget()])).to.deep.eq([
      { status: 'rejected', reason: down },
      { status: 'rejected', reason: down },
    ]);
    expect(dropped).to.deep.eq([1]);
    await src.forget();
    await src.forget();
    expect(dropped).to.deep.eq([1, 1]);
  });

  it('a drop that fails late does not displace the running drop of a newer token', async () => {
    const dropped: (number | null)[] = [];
    const settle: ((err?: Error) => void)[] = [];
    const tokens = {
      ...providerTokens(),
      dropAccessToken: (_identity: IdentityRef, _provider: string, token: ProviderAccessToken) => {
        dropped.push(token.version);
        return new Promise<void>((resolve, reject) => settle.push((err) => (err ? reject(err) : resolve())));
      },
    };
    const src = new DelegatedGraphTokenSource(tokens, ALICE, 'corp');
    await src.token(['Files.Read']);
    const first = src.forget();
    await src.token(['Files.Read']);
    const second = src.forget();
    settle[0](new Error('store down'));
    expect((await Promise.allSettled([first]))[0].status).to.eq('rejected');
    let done = false;
    const third = src.forget().then(() => (done = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(dropped).to.deep.eq([1, 2]);
    expect(done).to.eq(false);
    settle[1]();
    await Promise.all([second, third]);
  });

  it('delegated refusal is ConsentRequired with the consent URL for the scopes', () => {
    const err = new DelegatedGraphTokenSource(providerTokens(), ALICE, 'corp').refusal(['Mail.Send']);
    expect(err).to.be.instanceOf(ConsentRequired);
    expect((err as ConsentRequired).details).to.deep.include({ provider: 'corp', missing_scopes: ['Mail.Send'], consent_url: '/auth/oidc/corp/consent?scopes=Mail.Send' });
  });

  it('client secret runs the client credentials grant for /.default and caches until 5 minutes before expiry', async () => {
    let now = new Date('2026-12-19T10:00:00Z');
    let n = 0;
    const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: `app-${++n}`, token_type: 'Bearer', expires_in: 3600 } }));
    const src = new ClientSecretGraphTokenSource(t, { tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' }, () => now);
    expect(await src.token()).to.eq('app-1');
    expect(await src.token()).to.eq('app-1');
    expect(new URLSearchParams(String(t.requests[0].body)).get('scope')).to.eq('https://graph.microsoft.com/.default');
    now = new Date('2026-12-19T10:56:00Z');
    expect(await src.token()).to.eq('app-2');
  });

  it('client secret refuses an answer without a token and never quotes it', async () => {
    for (const answer of [{ status: 400, json: { error: 'invalid_client', error_description: 'secret sec is wrong' } }, { body: Buffer.from('{"access_token":"leaked-app-token"') }]) {
      const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => answer);
      const err = await new ClientSecretGraphTokenSource(t, { tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' }).token().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).to.have.property('name', 'UnexpectedServerError');
      expect(String(err)).not.to.match(/leaked|secret|invalid_client/);
    }
  });

  it('client secret asks for the Graph of the cloud it is given, at that cloud\'s authority', async () => {
    const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.us/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: 'gov-1', expires_in: 3600 } }));
    const src = new ClientSecretGraphTokenSource(t, { ...APP, authority: 'https://login.microsoftonline.us/', graphEndpoint: 'https://graph.microsoft.us/' });
    expect(await src.token()).to.eq('gov-1');
    expect(new URLSearchParams(String(t.requests[0].body)).get('scope')).to.eq('https://graph.microsoft.us/.default');
  });

  it('client secret refuses a Graph endpoint that is not an https origin', () => {
    for (const graphEndpoint of ['http://graph.microsoft.us', 'https://graph.microsoft.us/v1.0', 'https://graph.microsoft.us?x=1', 'https://u:p@graph.microsoft.us', 'graph.microsoft.us']) {
      expect(() => new ClientSecretGraphTokenSource(new FakeGraphTransport(), { ...APP, graphEndpoint })).to.throw('graphEndpoint must be an https origin');
    }
  });

  it('client secret goes only to an https or loopback authority, and no redirect is followed', async () => {
    for (const authority of ['http://login.example', 'ftp://127.0.0.1', 'http://localhost.example', 'login.example']) {
      expect(() => new ClientSecretGraphTokenSource(new FakeGraphTransport(), { ...APP, authority })).to.throw('authority must be an https URL');
    }
    const t = new FakeGraphTransport().on('POST', 'http://127.0.0.1:8080/tid-1/oauth2/v2.0/token', () => ({ status: 307, headers: { location: 'https://evil.example/' } }));
    const err = await new ClientSecretGraphTokenSource(t, { ...APP, authority: 'http://127.0.0.1:8080' }).token().then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(err)).to.contain('answered HTTP 307');
    expect(t.requests.map((r) => r.redirect)).to.deep.eq(['manual']);
  });

  it('client secret and application token show in no inspection of the source or its client', async () => {
    const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: 'app-hidden', expires_in: 3600 } }));
    const src = new ClientSecretGraphTokenSource(t, { ...APP, clientSecret: 'sec-hidden' });
    expect(await src.token()).to.eq('app-hidden');
    // The fake transport keeps what was sent.
    t.requests.length = 0;
    const c = new GraphClient({ transport: t, tokens: src });
    for (const shown of [inspect(src, { depth: 9, showHidden: true }), JSON.stringify(src), inspect(c, { depth: 9, showHidden: true }), JSON.stringify(c)]) {
      expect(shown).not.to.match(/hidden/);
    }
  });

  it('client secret forget drops the cached application token', async () => {
    let n = 0;
    const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: `app-${++n}`, token_type: 'Bearer', expires_in: 3600 } }));
    const src = new ClientSecretGraphTokenSource(t, { tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' });
    expect(await src.token()).to.eq('app-1');
    await src.forget();
    expect(await src.token()).to.eq('app-2');
  });
});
