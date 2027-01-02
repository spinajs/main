/**
 * An app with one generic provider configured only by its issuer URL logs in over HTTP and gets a session, with the state
 * and the links in the database: SQLite, and Postgres when the shared test server answers. The IdP is the in-memory fake
 * behind OidcHttpClient.
 */
import 'mocha';
import { expect } from 'chai';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import * as cs from 'cookie-signature';

import { DI } from '@spinajs/di';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { MemoryNonceStore } from '@spinajs/authn';
import { AUTHN_FAILURE_BODY, IdentityLinkStore, IdentityStore, NonceStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { AuthnNonce, DbIdentityLinkStore, DbNonceStore } from '@spinajs/authn-orm';
import { FakeIdentityStore, MemoryLinkStore, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';
import { RecordingActionHook } from '@spinajs/hooks/testing';

import { flowCookieName } from '../src/flow/cookie.js';
import { OidcHttpClient } from '../src/http/client.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { COOKIE_SECRET, MEMORY_SESSIONS, cookiesOf, oidcServer } from './support/oidc-server.js';
import type { OidcServer, OidcServerOptions } from './support/oidc-server.js';

const PG_SERVER = { Driver: 'orm-driver-postgres', Host: '127.0.0.1', Port: 15432, User: 'postgres', Password: 'postgres' };
const BROWSER = { accept: 'text/html', 'sec-fetch-mode': 'navigate' };
const FLOW = flowCookieName('test');
const SESSION = 'ssid';

async function pgExecute(run: (admin: OrmDriver) => PromiseLike<unknown>): Promise<void> {
  const admin = await DI.child().resolve<OrmDriver>(PostgresOrmDriver, [{ Name: 'authn-oidc-admin', ...PG_SERVER, Database: 'test', Pool: { Max: 1, AcquireTimeout: 15000 } }]);
  await admin.connect();
  try {
    await run(admin);
  } finally {
    await admin.disconnect();
  }
}

/** A server with the provider 'corp', which the app configures by its issuer URL alone. */
const corpServer = (idp: FakeIdp, services: OidcServerOptions['services'], o: { authn?: Record<string, unknown>; http?: Record<string, unknown>; db?: unknown; prepare?: OidcServerOptions['prepare'] } = {}): Promise<OidcServer> =>
  oidcServer({
    config: {
      authn: {
        session: MEMORY_SESSIONS,
        strategies: [{ name: 'oidc:corp', service: 'OidcStrategy' }],
        // Named, because @spinajs/authn-orm adds a second throttle to the process.
        throttle: { service: 'MemoryAuthnThrottle' },
        oidc: { providers: { corp: { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } }, ...o.authn },
      },
      http: o.http,
      db: o.db,
    },
    services: [[OidcHttpClient, idp], [PrincipalFactory, new RecordingPrincipalFactory()], ...services],
    prepare: o.prepare,
  });

for (const kind of ['sqlite', 'postgres'] as const) {
  describe(`authn-oidc over HTTP with its stores in ${kind}`, function () {
    this.timeout(60000);

    let server: OidcServer;
    let idp: FakeIdp;
    let database: string | undefined;
    let sessions: SessionIssuer;
    let links: IdentityLinkStore;
    let alice: IdentityRef;
    const hook = new RecordingActionHook(['authn.login.identified']);

    before(async function () {
      let connection: Record<string, unknown> = { Driver: 'orm-driver-sqlite', Filename: ':memory:' };
      if (kind === 'postgres') {
        const name = `authn_oidc_${randomBytes(4).toString('hex')}`;
        try {
          await pgExecute((admin) => admin.schema().createDatabase(name));
        } catch (err) {
          if (process.env.N10_REQUIRE_PG === '1') throw err;
          console.warn('      Postgres at 127.0.0.1:15432 is unreachable, suite skipped (N10_REQUIRE_PG=1 fails instead)');
          this.skip();
        }
        database = name;
        connection = { ...PG_SERVER, Database: name, Pool: { AcquireTimeout: 15000 } };
      }

      idp = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
      const identities = new FakeIdentityStore();
      alice = identities.add({ login: 'alice@example.test', email: 'alice@example.test' });
      server = await corpServer(idp, [[IdentityStore, identities], [ActionHook, hook]], {
        db: { DefaultConnection: 'authn-oidc', Connections: [{ Name: 'authn-oidc', ...connection }] },
        prepare: async (container) => {
          container.register(SqliteOrmDriver).as('orm-driver-sqlite');
          container.register(PostgresOrmDriver).as('orm-driver-postgres');
          container.register(DbNonceStore).as(NonceStore);
          container.register(DbIdentityLinkStore).as(IdentityLinkStore);
          await migrateTestDatabase(container);
        },
      });
      sessions = await server.app.resolve(SessionIssuer);
      links = await server.app.resolve(IdentityLinkStore);
    });

    after(async () => {
      await server?.app.dispose();
      if (database) await pgExecute((admin) => admin.schema().raw(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
    });

    const get = (path: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}) => server.request(path, { cookies, headers });

    async function login(sub: string, extra: Record<string, unknown> = {}, tamper?: 'wrong-nonce', headers: Record<string, string> = {}) {
      const begun = await get('/auth/oidc/corp');
      expect(begun.status).to.eq(302);
      const flow = cookiesOf(begun)[FLOW];
      const query = idp.authorize(begun.headers.get('location')!, { claims: { sub, ...extra }, ...(tamper ? { tamper } : {}) });
      const done = await get(`/auth/oidc/corp/callback?${new URLSearchParams(query)}`, { [FLOW]: flow }, headers);
      return { begun, flow, query, done };
    }

    it('starts the code flow with PKCE S256 at the endpoint discovery found', async () => {
      const res = await get('/auth/oidc/corp');
      expect(res.status).to.eq(302);
      const loc = new URL(res.headers.get('location')!);
      expect(`${loc.origin}${loc.pathname}`).to.eq(idp.discovery.authorization_endpoint);
      expect(loc.searchParams.get('response_type')).to.eq('code');
      expect(loc.searchParams.get('code_challenge_method')).to.eq('S256');
      expect(loc.searchParams.get('redirect_uri')).to.eq(`${server.base}/auth/oidc/corp/callback`);
      expect(idp.requests.map((r) => r.url)).to.include(idp.discoveryUrl);
      const set = res.headers.getSetCookie().find((l) => l.startsWith(`${FLOW}=`))!;
      expect(set).to.match(/HttpOnly/i).and.match(/SameSite=Lax/i);
      expect(res.headers.get('cache-control')).to.eq('no-store');
    });

    /** GET with the Host and other headers exactly as given; fetch would set Host itself. */
    const rawGet = (path: string, headers: Record<string, string>) =>
      new Promise<{ status: number; location?: string; body: string }>((resolve, reject) => {
        const url = new URL(path, server.base);
        const r = httpRequest({ host: url.hostname, port: url.port, path: url.pathname, method: 'GET', headers: { accept: 'application/json', ...headers }, setHost: false }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, body }));
        });
        r.on('error', reject);
        r.end();
      });
    const redirectUriOf = (location: string | undefined) => new URL(location!).searchParams.get('redirect_uri');

    it('answers 400 for a forged Host that is no origin, and starts no flow', async () => {
      for (const host of ['evil.example/x', 'evil.example?x', 'user@evil.example', 'evil.example:99999']) {
        const res = await rawGet('/auth/oidc/corp', { host });
        expect(res.status, host).to.eq(400);
        expect(JSON.parse(res.body), host).to.deep.eq({ error: { code: 'E_OIDC_ORIGIN' } });
        expect(res.body, host).to.not.include('evil');
      }
      expect((await rawGet('/auth/oidc/corp', { host: 'evil.example/x', accept: 'text/html' })).status, 'a browser').to.eq(400);
    });

    it('ignores X-Forwarded-Host and -Proto from an untrusted peer: the redirect URI is on Host', async () => {
      const host = new URL(server.base).host;
      const res = await rawGet('/auth/oidc/corp', { host, 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' });
      expect(res.status).to.eq(302);
      expect(redirectUriOf(res.location)).to.eq(`${server.base}/auth/oidc/corp/callback`);
    });

    it('builds the redirect URI on authn.http.publicOrigin when set, whatever Host says', async () => {
      const { config } = server.app;
      config.set(['authn', 'http', 'publicOrigin'], 'https://app.example.test');
      try {
        for (const host of ['evil.example', 'evil.example/x']) {
          const res = await rawGet('/auth/oidc/corp', { host });
          expect(res.status, host).to.eq(302);
          expect(redirectUriOf(res.location), host).to.eq('https://app.example.test/auth/oidc/corp/callback');
        }
      } finally {
        config.set(['authn', 'http', 'publicOrigin'], null);
      }
    });

    it('a user linked in authn_identity logs in and gets a session; the hooks get the mapped claims', async () => {
      await links.link(alice, { provider: 'oidc:corp', subject: 'kc-alice' });
      const { done } = await login('kc-alice', { email: 'alice@example.test', name: 'Alice', groups: ['eng'] });
      expect(done.status).to.eq(303);
      expect(done.headers.get('location')).to.eq('/');
      const signed = cookiesOf(done)[SESSION];
      expect(signed, 'express signed-cookie format').to.match(/^s%3A/);
      const rawId = cs.unsign(decodeURIComponent(signed).slice(2), COOKIE_SECRET);
      expect(rawId, 'a signed session cookie').to.be.a('string');
      expect((await sessions.restore(rawId as string))?.identity).to.deep.eq(alice);
      expect(cookiesOf(done)[FLOW]).to.eq('');
      const { identity, external } = hook.calls.filter((c) => c.phase === 'before').at(-1)!.input as AuthnLoginIdentifiedInput;
      expect(identity).to.deep.eq(alice);
      expect(external).to.deep.include({ provider: 'oidc:corp', subject: 'kc-alice', email: 'alice@example.test' });
      expect(external?.claims).to.deep.include({ name: 'Alice', groups: ['eng'] });
    });

    it('the state is claimed once in authn_nonce: a replayed callback fails', async () => {
      const { flow, query, done } = await login('kc-alice');
      expect(done.status).to.eq(303);
      const again = await get(`/auth/oidc/corp/callback?${new URLSearchParams(query)}`, { [FLOW]: flow });
      expect(again.status).to.eq(401);
      expect(await AuthnNonce.where('k', 'like', 'oidc-state:%')).to.not.have.length(0);
    });

    it('a first login of an unlinked subject fails with the login failure answer while JIT is off', async () => {
      const { done } = await login('kc-stranger', { email: 'alice@example.test', email_verified: true });
      expect(done.status).to.eq(401);
      const body = (await done.json()) as { error?: { code?: string } };
      expect(body.error?.code).to.eq('E_AUTH_FAILED');
      expect(cookiesOf(done)[SESSION]).to.eq(undefined);
      expect(await links.find('oidc:corp', 'kc-stranger')).to.eq(null);
    });

    it('a tampered ID token answers the same failure', async () => {
      const { done } = await login('kc-alice', {}, 'wrong-nonce');
      expect(done.status).to.eq(401);
      expect(((await done.json()) as { error?: { code?: string } }).error?.code).to.eq('E_AUTH_FAILED');
    });

    it('a browser lands on a same-site page that moves on, so the Strict session cookie travels', async () => {
      const { done } = await login('kc-alice', {}, undefined, BROWSER);
      expect(done.status).to.eq(200);
      expect(done.headers.get('content-type')).to.match(/text\/html/);
      expect(await done.text()).to.contain('http-equiv="refresh"');
      expect(cookiesOf(done)[SESSION]).to.be.a('string');
    });

    it('a browser failure goes to the failure page with no reason', async () => {
      const { done } = await login('kc-stranger', {}, undefined, BROWSER);
      expect(done.status).to.eq(303);
      expect(done.headers.get('location')).to.eq('/');
    });

    describe('input validation answers as the login failure does', () => {
      const clearsFlow = (res: Response) => expect(cookiesOf(res)[FLOW], 'the flow cookie is cleared').to.eq('');

      it('a provider outside the name pattern: 401 for a client, 303 to the failure page for a browser', async () => {
        const api = await get('/auth/oidc/co%24rp');
        expect(api.status).to.eq(401);
        expect(((await api.json()) as { error?: { code?: string } }).error?.code).to.eq('E_AUTH_FAILED');
        clearsFlow(api);
        const browser = await get(`/auth/oidc/${'a'.repeat(65)}`, {}, BROWSER);
        expect(browser.status).to.eq(303);
        expect(browser.headers.get('location')).to.eq('/');
      });

      it('the begin query is closed and capped', async () => {
        expect((await get('/auth/oidc/corp?utm=1')).status).to.eq(401);
        expect((await get(`/auth/oidc/corp?returnTo=/${'a'.repeat(1024)}`)).status).to.eq(401);
        expect((await get('/auth/oidc/corp?returnTo=a&returnTo=b')).status).to.eq(401);
        expect((await get('/auth/oidc/corp?returnTo=%2Fhome')).status).to.eq(302);
        expect((await get('/auth/oidc/corp?utm=1', {}, BROWSER)).status).to.eq(303);
      });

      it('the callback caps its values but tolerates the keys an IdP appends', async () => {
        const begun = await get('/auth/oidc/corp');
        const flow = cookiesOf(begun)[FLOW];
        const query = idp.authorize(begun.headers.get('location')!, { claims: { sub: 'kc-alice' } });
        const long = await get(`/auth/oidc/corp/callback?${new URLSearchParams({ ...query, code: 'c'.repeat(4097) })}`, { [FLOW]: flow });
        expect(long.status).to.eq(401);
        clearsFlow(long);

        const again = await get('/auth/oidc/corp');
        const flow2 = cookiesOf(again)[FLOW];
        const query2 = idp.authorize(again.headers.get('location')!, { claims: { sub: 'kc-alice' } });
        const ok = await get(`/auth/oidc/corp/callback?${new URLSearchParams({ ...query2, session_state: 'abc', scope: 'openid' })}`, { [FLOW]: flow2 });
        expect(ok.status).to.eq(303);
      });

      it('a repeated callback parameter fails', async () => {
        const res = await get('/auth/oidc/corp/callback?state=a&state=b', { [FLOW]: 'x' });
        expect(res.status).to.eq(401);
      });

      it('back-channel logout: an oversized, non-form or unknown-provider request answers 400 invalid_request', async () => {
        const post = (path: string, body: string, type: string) => fetch(`${server.base}${path}`, { method: 'POST', headers: { 'content-type': type }, body });
        const FORM = 'application/x-www-form-urlencoded';
        const big = await post('/auth/oidc/corp/backchannel-logout', new URLSearchParams({ logout_token: 'a'.repeat(16385) }).toString(), FORM);
        expect(big.status).to.eq(400);
        expect(await big.json()).to.deep.eq({ error: 'invalid_request' });
        const json = await post('/auth/oidc/corp/backchannel-logout', JSON.stringify({ logout_token: 'a.b.c' }), 'application/json');
        expect(json.status).to.eq(400);
        expect(await json.json()).to.deep.eq({ error: 'invalid_request' });
        const none = await fetch(`${server.base}/auth/oidc/corp/backchannel-logout`, { method: 'POST' });
        expect(none.status).to.eq(400);
        expect(await none.json()).to.deep.eq({ error: 'invalid_request' });
        const odd = await post('/auth/oidc/co%24rp/backchannel-logout', 'logout_token=a.b.c', FORM);
        expect(odd.status).to.eq(400);
        expect(await odd.json()).to.deep.eq({ error: 'invalid_request' });
        const page = await fetch(`${server.base}/auth/oidc/corp/backchannel-logout`, { method: 'POST', headers: { 'content-type': FORM, accept: 'text/html, */*; q=.2' }, body: 'logout_token=a.b.c' });
        expect([page.status, await page.json()], 'JSON whatever Accept says').to.deep.eq([400, { error: 'invalid_request' }]);
      });
    });

    it('the link routes answer 404 for an unknown provider, to a browser form too', async () => {
      for (const accept of ['application/json', 'text/html']) {
        const res = await fetch(`${server.base}/auth/oidc/nope/link`, { method: 'POST', redirect: 'manual', headers: { accept } });
        expect([res.status, res.headers.get('cache-control')], accept).to.deep.eq([404, 'no-store']);
      }
    });

    it('the link routes refuse a request without a session', async () => {
      const res = await fetch(`${server.base}/auth/oidc/corp/link`, { method: 'POST', redirect: 'manual', headers: { accept: 'application/json' } });
      expect([401, 404]).to.include(res.status);
    });
  });
}

describe('the shipped rate limits of the OIDC routes over HTTP', function () {
  this.timeout(60000);

  const W = 61;
  const limit = { limit: 1, windowSeconds: W };
  let server: OidcServer;
  const get = (path: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}) => server.request(path, { cookies, headers });
  const rateLimitHeaders = (res: Response) => ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'].filter((h) => res.headers.get(h) !== null);

  before(async () => {
    const idp = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
    server = await corpServer(idp, [[IdentityStore, new FakeIdentityStore()], [IdentityLinkStore, new MemoryLinkStore()], [NonceStore, new MemoryNonceStore()]], {
      authn: { rateLimit: { begin: limit, callback: limit, reauth: limit } },
      http: { routes: { middlewares: [{ service: 'RateLimitMiddleware', options: [1, W] }] } },
    });
  });

  after(() => server?.app.dispose());

  it('a begin over the limit gets the OIDC failure answer with Retry-After: 401 for a fetch, 303 for a navigation, the flow cookie cleared', async () => {
    expect((await get('/auth/oidc/corp')).status).to.eq(302);
    const fetched = await get('/auth/oidc/corp');
    expect(fetched.status).to.eq(401);
    expect(await fetched.json()).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(Number(fetched.headers.get('retry-after'))).to.be.within(1, W);
    expect(fetched.headers.get('cache-control')).to.eq('no-store');
    expect(cookiesOf(fetched)[FLOW]).to.eq('');
    expect(rateLimitHeaders(fetched)).to.deep.eq([]);

    const navigated = await get('/auth/oidc/corp', {}, BROWSER);
    expect(navigated.status).to.eq(303);
    expect(navigated.headers.get('location')).to.eq('/');
    expect(Number(navigated.headers.get('retry-after'))).to.be.within(1, W);
    expect(cookiesOf(navigated)).to.have.property(FLOW, '');
    expect(rateLimitHeaders(navigated)).to.deep.eq([]);
  });

  it('a callback over the limit adds Retry-After to the failure it would give anyway', async () => {
    const first = await get('/auth/oidc/corp/callback?state=s&code=c');
    expect([first.status, first.headers.get('retry-after')]).to.deep.eq([401, null]);
    const limited = await get('/auth/oidc/corp/callback?state=s&code=c');
    expect(limited.status).to.eq(401);
    expect(await limited.json()).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(Number(limited.headers.get('retry-after'))).to.be.within(1, W);
    expect(rateLimitHeaders(limited)).to.deep.eq([]);
  });

  // The floor configured above reaches no OIDC route: each has a limit of its own, or none declared. The unit test
  // in rate-limit.test.ts pins that the floor itself is dropped; reauth's own limit, lowered to 1, shows limits apply.
  it('back-channel logout is never limited, while the other routes are', async () => {
    for (let i = 0; i < 4; i++) {
      const res = await server.request('/auth/oidc/corp/backchannel-logout', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'logout_token=a.b.c' });
      expect(res.status, `logout token ${i + 1}`).to.eq(400);
      expect(rateLimitHeaders(res)).to.deep.eq([]);
    }
    // Without a session reauth fails anyway; only the limit adds Retry-After.
    expect((await get('/auth/oidc/corp/reauth')).headers.get('retry-after')).to.eq(null);
    const limited = await get('/auth/oidc/corp/reauth');
    expect(limited.status, 'the limit of reauth: the OIDC failure answer').to.eq(401);
    expect(await limited.json()).to.deep.eq(AUTHN_FAILURE_BODY);
    expect(Number(limited.headers.get('retry-after'))).to.be.within(1, W);
    expect(rateLimitHeaders(limited)).to.deep.eq([]);
  });
});
