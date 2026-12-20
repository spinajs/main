import { expect } from 'chai';
import 'mocha';
import { ConsentRequired, ProviderAccessToken } from '@spinajs/authn-oidc';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { ClientSecretGraphTokenSource, DelegatedGraphTokenSource } from '../src/index.js';
import { FakeGraphTransport } from '../src/testing/index.js';

const ALICE: IdentityRef = { type: 'user', id: 'alice' };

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

  it('client secret forget drops the cached application token', async () => {
    let n = 0;
    const t = new FakeGraphTransport().on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: `app-${++n}`, token_type: 'Bearer', expires_in: 3600 } }));
    const src = new ClientSecretGraphTokenSource(t, { tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' });
    expect(await src.token()).to.eq('app-1');
    await src.forget();
    expect(await src.token()).to.eq('app-2');
  });
});
