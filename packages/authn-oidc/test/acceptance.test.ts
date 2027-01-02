/**
 * Plan N10 task 8, canvas-like acceptance (H36): an app with one generic provider configured only by its issuer URL
 * logs in over HTTP and gets a session, with the state and the links in the database (SQLite, and Postgres when the
 * shared test server answers). The IdP is the in-memory fake behind OidcHttpClient (no network to an IdP, so no
 * Keycloak container). The kit's FakeAuthnService and MemorySessionIssuer stand in for the core service and the
 * session store here; test/core.test.ts runs the strategy under the core's real registry and service. N8a's session
 * middleware is not merged, so the link routes have no session to work with.
 */
import 'mocha';
import '@spinajs/log';
import { expect } from 'chai';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as cs from 'cookie-signature';

import { Bootstrapper, DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { BaseController, Controllers, HttpServer, ServerMiddleware } from '@spinajs/http';
import { FILE_PROVIDER_INSTANCES, fsService } from '@spinajs/fs';
import type { fs } from '@spinajs/fs';
import { Orm, OrmDriver, QueryContext, modelDriver, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';
import { AuthenticationStrategy, AuthnService, IdentityLinkStore, IdentityStore, NonceStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { ExternalSubject, IdentityRef } from '@spinajs/authn/contracts';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { AuthnNonce, DbIdentityLinkStore, DbNonceStore } from '@spinajs/authn-orm';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeIdentityStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, throttleParams } from '@spinajs/authn-testing';

import { OidcController } from '../src/controllers/OidcController.js';
import { OidcHttpClient } from '../src/http/client.js';
import { OidcRequestArg } from '../src/args.js';
import { OidcLogin } from '../src/login.js';
import { OidcProviders } from '../src/providers.js';
import { OidcBootstrapper } from '../src/bootstrap.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';

type DbKind = 'sqlite' | 'postgres';

/**
 * What the factories below hand out; each suite sets its own. The DI registry unregisters by type name, and every
 * factory's name is 'Function', so unregistering one would take others' factories (the logger's) with it: these are
 * registered once for the whole run instead.
 */
const current: { idp?: FakeIdp; identities?: FakeIdentityStore; nonces?: DbNonceStore; links?: DbIdentityLinkStore; sessions?: MemorySessionIssuer; service?: FakeAuthnService } = {};
let factoriesRegistered = false;
function registerFactories(): void {
  if (factoriesRegistered) return;
  factoriesRegistered = true;
  DI.register(() => current.idp!).as(OidcHttpClient);
  DI.register(() => current.identities!).as(IdentityStore);
  DI.register(() => current.nonces!).as(NonceStore);
  DI.register(() => current.links!).as(IdentityLinkStore);
  DI.register(() => current.sessions!).as(SessionIssuer);
  DI.register(() => current.service!).as(AuthnService);
}
const PG_SERVER = { Host: '127.0.0.1', Port: 15432, User: 'postgres', Password: 'postgres', Database: 'test' };
const COOKIE_SECRET = randomBytes(24).toString('hex');

class HookLog extends ActionHook<'authn.login.identified'> {
  static calls: [IdentityRef, ExternalSubject][] = [];
  readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
  async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
    const input: AuthnLoginIdentifiedInput = ctx.input;
    if (input.external) HookLog.calls.push([input.identity, input.external]);
  }
}

function configurationFor(connection: Record<string, unknown>) {
  return class AcceptanceConfiguration extends FrameworkConfiguration {
    // load(), not onLoad(): the values are built over the loaded package configs, and the schemas check the result.
    public async load(): Promise<void> {
      await super.load();
      const c = this.Config as Record<string, any>;
      c.logger = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
      c.http = { ...c.http, port: 0, cookie: { ...c.http?.cookie, secret: COOKIE_SECRET } };
      // Only the controller under test: package defaults list the controller dirs of every installed package.
      c.system = { ...c.system, dirs: { ...c.system?.dirs, controllers: [] } };
      c.fs = {
        ...c.fs,
        defaultProvider: 'n10-acceptance',
        providers: [
          ...((c.fs?.providers ?? []) as { name?: string }[]).filter((p) => p.name !== '__fs_controller_cache__'),
          { service: 'fsNative', name: '__fs_controller_cache__', basePath: join(tmpdir(), 'spinajs-n10-acceptance-cache') },
          { service: 'fsNative', name: 'n10-acceptance', basePath: join(tmpdir(), 'spinajs-n10-acceptance') },
        ],
      };
      // authn-orm brings the SQL store for rate limits; the app's own database is not migrated here.
      c.throttle = { ...c.throttle, service: 'MemoryThrottleStore' };
      c.db = { ...c.db, DefaultConnection: connection.Name, Connections: [connection] };
      // The canvas-like setup: one generic provider, configured by its issuer URL only.
      c.authn = { ...c.authn, linking: { jit: false, byVerifiedEmail: false }, oidc: { providers: { corp: { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } } };
    }
  };
}

async function pgAdmin(): Promise<OrmDriver> {
  const container = DI.child();
  const driver = await container.resolve<OrmDriver>(PostgresOrmDriver, [{ Name: 'n10-pg-admin', Driver: 'orm-driver-postgres', ...PG_SERVER, Pool: { Max: 1, AcquireTimeout: 15000 } }]);
  await driver.connect();
  return driver;
}

const raw = (driver: OrmDriver, sql: string, context = QueryContext.Select): Promise<any> =>
  (driver as unknown as { executeOnDb(sql: string, b: unknown[], c: QueryContext): Promise<any> }).executeOnDb(sql, [], context);

for (const kind of ['sqlite', 'postgres'] as DbKind[]) {
  describe(`authn-oidc canvas-like acceptance (${kind})`, function () {
    this.timeout(60000);

    let base: string;
    let idp: FakeIdp;
    let dbContainer: IContainer;
    let orm: Orm;
    let database: string | undefined;
    let identities: FakeIdentityStore;
    let sessions: MemorySessionIssuer;
    let links: DbIdentityLinkStore;
    let alice: IdentityRef;
    let flowName: string;
    let sessionName: string;
    const registered: unknown[] = [];

    const register = <T>(impl: Class<T>, as: Class<T>) => {
      DI.register(impl).as(as);
      registered.push(impl);
    };

    before(async function () {
      let connection: Record<string, unknown>;
      if (kind === 'postgres') {
        let admin: OrmDriver;
        try {
          admin = await pgAdmin();
        } catch (err) {
          if (process.env.N10_REQUIRE_PG === '1') throw err;
          console.warn('      Postgres at 127.0.0.1:15432 is unreachable, suite skipped (N10_REQUIRE_PG=1 fails instead)');
          this.skip();
        }
        database = `n10_acceptance_${randomBytes(4).toString('hex')}`;
        try {
          await admin!.schema().createDatabase(database);
        } finally {
          await admin!.disconnect();
        }
        connection = { Name: 'n10-acceptance', Driver: 'orm-driver-postgres', ...PG_SERVER, Database: database, Pool: { AcquireTimeout: 15000 } };
      } else {
        connection = { Name: 'n10-acceptance', Driver: 'orm-driver-sqlite', Filename: ':memory:' };
      }

      register(configurationFor(connection) as unknown as Class<Configuration>, Configuration);
      // The database in a child container, as authn-orm's own tests run it.
      dbContainer = DI.child();
      dbContainer.register(SqliteOrmDriver).as('orm-driver-sqlite');
      dbContainer.register(PostgresOrmDriver).as('orm-driver-postgres');
      ({ orm } = await migrateTestDatabase(dbContainer));

      idp = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
      identities = new FakeIdentityStore();
      sessions = new MemorySessionIssuer();
      links = await dbContainer.resolve(DbIdentityLinkStore);
      const nonces = await dbContainer.resolve(DbNonceStore);
      alice = identities.add({ login: 'alice@example.test', email: 'alice@example.test' });

      current.idp = idp;
      current.identities = identities;
      current.nonces = nonces;
      current.links = links;
      current.sessions = sessions;
      registerFactories();
      register(HookLog, ActionHook);
      // The runner reads its hooks when it resolves: one an earlier suite resolved would not know HookLog.
      DI.uncache(DefaultHooks);
      DI.uncache(Hooks);

      // What the app's boot does: bootstrappers, then the core lists 'oidc:corp' among authn.strategies (N1's registry
      // instantiates the registered factory of that name).
      await (await DI.resolve(OidcBootstrapper)).bootstrap();
      const factory = (DI.getRegisteredTypes(AuthenticationStrategy) ?? []).find((t) => (t as { name?: string }).name === 'oidc:corp') as unknown as (c: IContainer) => Promise<AuthenticationStrategy>;
      expect(factory, 'the bootstrapper registers the oidc:corp strategy service').to.be.a('function');
      const strategy = await factory(DI.RootContainer);
      expect(strategy.name).to.eq('oidc:corp');

      const service = new FakeAuthnService({
        strategies: [strategy],
        throttle: new FakeBackoffThrottle(throttleParams({})),
        identities,
        links,
        linking: { jit: false, byVerifiedEmail: false },
        policy: new EnrolledMfaPolicy([]),
        steps: [],
        sessions,
        listeners: [new RecordingEventListener()],
        principals: new RecordingPrincipalFactory(),
        hooks: await DI.resolve(Hooks),
      });
      current.service = service;
      register(OidcController, BaseController);

      for (const b of (await DI.resolve(Array.ofType(Bootstrapper))) as Bootstrapper[]) {
        if (!(b instanceof OidcBootstrapper)) await b.bootstrap();
      }
      await DI.resolve(fsService);
      await DI.resolve(Controllers);
      const server = (await DI.resolve(HttpServer)) as HttpServer;
      await server.start();
      base = `http://127.0.0.1:${(server.Server.address() as AddressInfo).port}`;
      const env = (await DI.resolve(OidcProviders)).env;
      const relaxed = env === 'test' || env === 'development' || env === 'dev';
      flowName = relaxed ? 'spinajs-oidc' : '__Host-spinajs-oidc';
      sessionName = relaxed ? 'ssid' : '__Host-ssid';
    });

    after(async () => {
      await DI.get(HttpServer)?.stop();
      DI.uncache(HttpServer);
      DI.uncache(Controllers);
      for (const type of DI.getRegisteredTypes(BaseController) ?? []) DI.uncache(type);
      DI.uncache(BaseController);
      for (const type of DI.getRegisteredTypes(ServerMiddleware) ?? []) DI.uncache(type);
      DI.uncache(ServerMiddleware);
      for (const impl of registered) DI.unregister(impl as Class<unknown>);
      registered.length = 0;
      DI.uncache(OidcRequestArg);
      DI.uncache(OidcLogin);
      DI.uncache(OidcProviders);
      DI.uncache(Configuration);
      // Resolved in the root while the app ran; later suites resolve these in their own child containers.
      for (const type of [OidcHttpClient, NonceStore, IdentityLinkStore, SessionIssuer, AuthnService, DefaultHooks, Hooks, HookLog] as Class<unknown>[]) DI.uncache(type);
      HookLog.calls = [];
      await orm?.dispose();
      // fsTemp's cleanup interval would keep the mocha process alive after the last suite.
      for (const provider of DI.get<Map<string, fs>>(FILE_PROVIDER_INSTANCES)?.values() ?? []) await provider.dispose();
      // The app resolved an Orm in the root too; the models write on the latest one, so the next suite needs its own.
      DI.uncache(Orm);
      DI.uncache(OrmMigrator);
      DI.uncache(OrmMigrationGuard);
      if (database) {
        const admin = await pgAdmin();
        try {
          await raw(admin, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`, QueryContext.Schema);
        } finally {
          await admin.disconnect();
        }
      }
    });

    const cookiesOf = (res: Response): Record<string, string> =>
      Object.fromEntries(
        res.headers.getSetCookie().map((line) => {
          const pair = line.split(';')[0];
          const i = pair.indexOf('=');
          return [pair.slice(0, i), decodeURIComponent(pair.slice(i + 1))];
        }),
      );

    const get = (path: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        redirect: 'manual',
        headers: { accept: 'application/json', ...headers, cookie: Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ') },
      });

    async function login(sub: string, extra: Record<string, unknown> = {}, tamper?: 'wrong-nonce', headers: Record<string, string> = {}) {
      const begun = await get('/auth/oidc/corp');
      expect(begun.status).to.eq(302);
      const flow = cookiesOf(begun)[flowName];
      const query = idp.authorize(begun.headers.get('location')!, { claims: { sub, ...extra }, ...(tamper ? { tamper } : {}) });
      const done = await get(`/auth/oidc/corp/callback?${new URLSearchParams(query)}`, { [flowName]: flow }, headers);
      return { begun, flow, query, done };
    }

    it('starts the code flow with PKCE S256 at the endpoint discovery found', async () => {
      const res = await get('/auth/oidc/corp');
      expect(res.status).to.eq(302);
      const loc = new URL(res.headers.get('location')!);
      expect(`${loc.origin}${loc.pathname}`).to.eq(idp.discovery.authorization_endpoint);
      expect(loc.searchParams.get('response_type')).to.eq('code');
      expect(loc.searchParams.get('code_challenge_method')).to.eq('S256');
      expect(loc.searchParams.get('redirect_uri')).to.eq(`${base}/auth/oidc/corp/callback`);
      expect(idp.requests.map((r) => r.url)).to.include(idp.discoveryUrl);
      const set = res.headers.getSetCookie().find((l) => l.startsWith(`${flowName}=`))!;
      expect(set).to.match(/HttpOnly/i).and.match(/SameSite=Lax/i);
      expect(res.headers.get('cache-control')).to.eq('no-store');
    });

    /** GET with the Host and other headers exactly as given; fetch would set Host itself. */
    const rawGet = (path: string, headers: Record<string, string>) =>
      new Promise<{ status: number; location?: string; body: string }>((resolve, reject) => {
        const url = new URL(path, base);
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
      const host = new URL(base).host;
      const res = await rawGet('/auth/oidc/corp', { host, 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' });
      expect(res.status).to.eq(302);
      expect(redirectUriOf(res.location)).to.eq(`${base}/auth/oidc/corp/callback`);
    });

    it('builds the redirect URI on authn.http.publicOrigin when set, whatever Host says', async () => {
      const config = DI.get(Configuration)!;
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
      const signed = cookiesOf(done)[sessionName];
      expect(signed, 'express signed-cookie format').to.match(/^s:/);
      const rawId = cs.unsign(signed.slice(2), COOKIE_SECRET);
      expect(rawId, 'a signed session cookie').to.be.a('string');
      expect((await sessions.restore(rawId as string))?.identity).to.deep.eq(alice);
      expect(cookiesOf(done)[flowName]).to.eq('');
      const [identity, external] = HookLog.calls[HookLog.calls.length - 1];
      expect(identity).to.deep.eq(alice);
      expect(external).to.deep.include({ provider: 'oidc:corp', subject: 'kc-alice', email: 'alice@example.test' });
      expect(external.claims).to.deep.include({ name: 'Alice', groups: ['eng'] });
    });

    it('the state is claimed once in authn_nonce: a replayed callback fails', async () => {
      const { flow, query, done } = await login('kc-alice');
      expect(done.status).to.eq(303);
      const again = await get(`/auth/oidc/corp/callback?${new URLSearchParams(query)}`, { [flowName]: flow });
      expect(again.status).to.eq(401);
      const driver = modelDriver(AuthnNonce);
      const rows = (await raw(driver, `SELECT k FROM authn_nonce WHERE k LIKE 'oidc-state:%'`)) as { k: string }[];
      expect(rows.length).to.be.greaterThan(0);
    });

    it('a first login of an unlinked subject fails with the login failure answer while JIT is off', async () => {
      const { done } = await login('kc-stranger', { email: 'alice@example.test', email_verified: true });
      expect(done.status).to.eq(401);
      const body = (await done.json()) as { error?: { code?: string } };
      expect(body.error?.code).to.eq('E_AUTH_FAILED');
      expect(cookiesOf(done)[sessionName]).to.eq(undefined);
      expect(await links.find('oidc:corp', 'kc-stranger')).to.eq(null);
    });

    it('a tampered ID token answers the same failure', async () => {
      const { done } = await login('kc-alice', {}, 'wrong-nonce');
      expect(done.status).to.eq(401);
      expect(((await done.json()) as { error?: { code?: string } }).error?.code).to.eq('E_AUTH_FAILED');
    });

    it('a browser lands on a same-site page that moves on, so the Strict session cookie travels', async () => {
      const { done } = await login('kc-alice', {}, undefined, { accept: 'text/html', 'sec-fetch-mode': 'navigate' });
      expect(done.status).to.eq(200);
      expect(done.headers.get('content-type')).to.match(/text\/html/);
      expect(await done.text()).to.contain('http-equiv="refresh"');
      expect(cookiesOf(done)[sessionName]).to.be.a('string');
    });

    it('a browser failure goes to the failure page with no reason', async () => {
      const { done } = await login('kc-stranger', {}, undefined, { accept: 'text/html', 'sec-fetch-mode': 'navigate' });
      expect(done.status).to.eq(303);
      expect(done.headers.get('location')).to.eq('/');
    });

    describe('input validation answers as the login failure does', () => {
      const BROWSER = { accept: 'text/html', 'sec-fetch-mode': 'navigate' };
      const clearsFlow = (res: Response) => expect(cookiesOf(res)[flowName], 'the flow cookie is cleared').to.eq('');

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
        const flow = cookiesOf(begun)[flowName];
        const query = idp.authorize(begun.headers.get('location')!, { claims: { sub: 'kc-alice' } });
        const long = await get(`/auth/oidc/corp/callback?${new URLSearchParams({ ...query, code: 'c'.repeat(4097) })}`, { [flowName]: flow });
        expect(long.status).to.eq(401);
        clearsFlow(long);

        const again = await get('/auth/oidc/corp');
        const flow2 = cookiesOf(again)[flowName];
        const query2 = idp.authorize(again.headers.get('location')!, { claims: { sub: 'kc-alice' } });
        const ok = await get(`/auth/oidc/corp/callback?${new URLSearchParams({ ...query2, session_state: 'abc', scope: 'openid' })}`, { [flowName]: flow2 });
        expect(ok.status).to.eq(303);
      });

      it('a repeated callback parameter fails', async () => {
        const res = await get('/auth/oidc/corp/callback?state=a&state=b', { [flowName]: 'x' });
        expect(res.status).to.eq(401);
      });

      it('back-channel logout: an oversized, non-form or unknown-provider request answers 400 invalid_request', async () => {
        const post = (path: string, body: string, type: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': type }, body });
        const FORM = 'application/x-www-form-urlencoded';
        const big = await post('/auth/oidc/corp/backchannel-logout', new URLSearchParams({ logout_token: 'a'.repeat(16385) }).toString(), FORM);
        expect(big.status).to.eq(400);
        expect(await big.json()).to.deep.eq({ error: 'invalid_request' });
        const json = await post('/auth/oidc/corp/backchannel-logout', JSON.stringify({ logout_token: 'a.b.c' }), 'application/json');
        expect(json.status).to.eq(400);
        expect(await json.json()).to.deep.eq({ error: 'invalid_request' });
        const none = await fetch(`${base}/auth/oidc/corp/backchannel-logout`, { method: 'POST' });
        expect(none.status).to.eq(400);
        expect(await none.json()).to.deep.eq({ error: 'invalid_request' });
        const odd = await post('/auth/oidc/co%24rp/backchannel-logout', 'logout_token=a.b.c', FORM);
        expect(odd.status).to.eq(400);
        expect(await odd.json()).to.deep.eq({ error: 'invalid_request' });
        const page = await fetch(`${base}/auth/oidc/corp/backchannel-logout`, { method: 'POST', headers: { 'content-type': FORM, accept: 'text/html, */*; q=.2' }, body: 'logout_token=a.b.c' });
        expect([page.status, await page.json()], 'JSON whatever Accept says').to.deep.eq([400, { error: 'invalid_request' }]);
      });
    });

    it('the link routes answer 404 for an unknown provider, to a browser form too', async () => {
      for (const accept of ['application/json', 'text/html']) {
        const res = await fetch(`${base}/auth/oidc/nope/link`, { method: 'POST', redirect: 'manual', headers: { accept } });
        expect([res.status, res.headers.get('cache-control')], accept).to.deep.eq([404, 'no-store']);
      }
    });

    it('the link routes need the session authn-http restores (N8a): without it they refuse', async () => {
      const res = await fetch(`${base}/auth/oidc/corp/link`, { method: 'POST', redirect: 'manual', headers: { accept: 'application/json' } });
      expect([401, 404]).to.include(res.status);
    });

    // Last: it rebuilds the server with tight limits and a global floor, which the suite's after() then stops.
    describe('shipped rate limits over HTTP (RL-3)', () => {
      const KEYS = ['authn.oidc.rateLimit', 'http.routes.middlewares'];
      // A window per database kind and none other tests use: MemoryThrottleStore keys hold the limit and the window.
      const W = kind === 'sqlite' ? 61 : 62;
      const saved: unknown[] = [];
      const rateLimitHeaders = (res: Response) => ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'].filter((h) => res.headers.get(h) !== null);

      before(async () => {
        const config = DI.get(Configuration)!;
        for (const key of KEYS) saved.push(config.get(key));
        config.set('authn.oidc.rateLimit', { begin: { limit: 1, windowSeconds: W }, callback: { limit: 1, windowSeconds: W }, reauth: { limit: 1, windowSeconds: W } });
        config.set('http.routes.middlewares', [{ service: 'RateLimitMiddleware', options: [1, W] }]);
        await DI.get(HttpServer)?.stop();
        DI.uncache(HttpServer);
        DI.uncache(Controllers);
        for (const type of DI.getRegisteredTypes(BaseController) ?? []) DI.uncache(type);
        DI.uncache(BaseController);
        await DI.resolve(Controllers);
        const server = (await DI.resolve(HttpServer)) as HttpServer;
        await server.start();
        base = `http://127.0.0.1:${(server.Server.address() as AddressInfo).port}`;
      });

      after(() => {
        const config = DI.get(Configuration)!;
        KEYS.forEach((key, i) => config.set(key, saved[i]));
      });

      it('a begin over the limit gets the OIDC failure answer with Retry-After: 401 for a fetch, 303 for a navigation, the flow cookie cleared', async () => {
        expect((await get('/auth/oidc/corp')).status).to.eq(302);
        const fetched = await get('/auth/oidc/corp');
        expect(fetched.status).to.eq(401);
        expect(await fetched.json()).to.deep.eq(AUTHN_FAILURE_BODY);
        expect(Number(fetched.headers.get('retry-after'))).to.be.within(1, W);
        expect(fetched.headers.get('cache-control')).to.eq('no-store');
        expect(cookiesOf(fetched)).to.have.property(flowName, '');
        expect(rateLimitHeaders(fetched)).to.deep.eq([]);

        const navigated = await get('/auth/oidc/corp', {}, { accept: 'text/html', 'sec-fetch-mode': 'navigate' });
        expect(navigated.status).to.eq(303);
        expect(navigated.headers.get('location')).to.eq('/');
        expect(Number(navigated.headers.get('retry-after'))).to.be.within(1, W);
        expect(cookiesOf(navigated)).to.have.property(flowName, '');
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
          const res = await fetch(`${base}/auth/oidc/corp/backchannel-logout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'logout_token=a.b.c' });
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
  });
}

