import 'mocha';
import { expect } from 'chai';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { DefaultSessionIssuer } from '@spinajs/authn-session';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { BaseController, BasePath, Controllers, Get, HttpServer, Ok, ServerMiddleware } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';
import type { AuthnFacts, Principal } from '@spinajs/principal';
import { TENANCY_CONFIGURATION_SCHEMA, TenantUnavailable, currentTenant, runInTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AllTenants, NoTenant, TenantMiddleware, TenantRefused, assertCredentialTenant } from '../src/index.js';
import { TenantSocketContext } from '../src/socket.js';
import { TenantSocketSweep } from '../src/socket-sweep.js';
import { handshakeOutcome, startSocketApp } from './support/sockets.js';
import type { SocketApp } from './support/sockets.js';
import { SILENT_LOGGER, seedTenants, tenancyHttpApp, user } from './support/source.js';

const session = (tenant?: string): Principal => ({
  ...user('alice', { tenants: ['acme', 'frozen'] }),
  authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), sessionHandle: 'h1', ...(tenant === undefined ? {} : { tenant }) },
});

/** A principal of a per-request credential (an API token) bound to `tenant`, or to none. */
const token = (tenant?: string, tenants: readonly string[] = ['acme']): Principal => ({
  ...user('bot', { tenants }),
  authn: { method: 'token', strategy: 'token', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), ...(tenant === undefined ? {} : { tenant }) },
});

const context = (principal: Principal, tenant = 'acme'): IMiddlewareContext => ({ req: { hostname: 'localhost', headers: { 'x-tenant': tenant }, params: {} }, res: {}, storage: { Principal: principal } }) as unknown as IMiddlewareContext;

const outcome = (work: Promise<void>): Promise<string> =>
  work.then(
    () => 'admitted',
    (err: unknown) => (err instanceof TenantRefused ? `refused ${err.status}` : `unexpected ${String(err)}`),
  );

const SESSION = { service: 'MemorySessionStore', allowMemoryStore: true, expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 }, pendingTtlSeconds: 300, touchThresholdSeconds: 60 };
const alice = { type: 'user', id: 'alice' };
const signedIn = (): AuthnFacts => ({ method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });

describe('sessions bound to a tenant', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await tenancyHttpApp();
    await seedTenants();
  });

  afterEach(async () => {
    await app?.dispose();
  });

  it('assertCredentialTenant passes a session of the tenant and a principal that has no session', () => {
    assertCredentialTenant(session('acme'), 'acme');
    assertCredentialTenant(token(), 'acme');
    assertCredentialTenant(undefined, 'acme');
  });

  it('assertCredentialTenant refuses a session of another tenant, of all tenants and of none', () => {
    for (const bound of ['globex', 'acme2', 'acm', '*', undefined]) {
      expect(() => assertCredentialTenant(session(bound), 'acme'), String(bound)).to.throw(TenantUnavailable);
    }
  });

  it('assertCredentialTenant refuses a token bound to another tenant or to all tenants, and passes one bound to the tenant or to none', () => {
    assertCredentialTenant(token('acme'), 'acme');
    assertCredentialTenant(token(), 'acme');
    for (const bound of ['globex', 'acme2', 'acm', '*']) {
      expect(() => assertCredentialTenant(token(bound), 'acme'), bound).to.throw(TenantUnavailable);
    }
  });

  it('TenantMiddleware admits a token bound to the tenant or to none and refuses one bound to another tenant or to all', async () => {
    const mount = () => app.container.resolve(TenantMiddleware);

    expect(await outcome((await mount()).onBefore(context(token('acme'))))).to.equal('admitted');
    expect(await outcome((await mount()).onBefore(context(token('globex', ['acme', 'globex']))))).to.equal('refused 404');
    expect(await outcome((await mount()).onBefore(context(token('*'))))).to.equal('refused 404');
    expect(await outcome((await mount()).onBefore(context(token())))).to.equal('admitted');
  });

  it('TenantMiddleware admits a session of the tenant and refuses one of another tenant or of none', async () => {
    const mount = () => app.container.resolve(TenantMiddleware);

    expect(await outcome((await mount()).onBefore(context(session('acme'))))).to.equal('admitted');
    expect(await outcome((await mount()).onBefore(context(session('globex'))))).to.equal('refused 404');
    expect(await outcome((await mount()).onBefore(context(session())))).to.equal('refused 404');
    expect(await outcome((await mount()).onBefore(context(token())))).to.equal('admitted');
  });

  it('TenantMiddleware on an @AllTenants route refuses a session or token bound to one tenant and admits one bound to all tenants or to none', async () => {
    const mount = () => app.container.resolve(TenantMiddleware, [{ tenancy: 'all', reason: 'operator report' }]);

    for (const [name, principal] of [
      ['acme session', session('acme')],
      ['acme token', token('acme')],
      ['globex token', token('globex', ['acme', 'globex'])],
    ] as const) {
      const ctx = context(principal);
      const refusal = await (await mount()).onBefore(ctx).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(refusal, name).to.be.instanceOf(TenantRefused);
      expect(refusal instanceof TenantRefused && refusal.status, name).to.equal(404);
      expect(refusal instanceof TenantRefused && refusal.inner instanceof TenantUnavailable && refusal.inner.reason, name).to.equal('forbidden');
      expect(ctx.storage, name).to.not.have.property('Tenant');
    }
    for (const [name, principal] of [
      ['session of all tenants', session('*')],
      ['session of none', session()],
      ['token of all tenants', token('*')],
      ['token of none', token()],
    ] as const) {
      const ctx = context(principal);
      expect(await outcome((await mount()).onBefore(ctx)), name).to.equal('admitted');
      expect(ctx.storage.Tenant, name).to.deep.equal({ kind: 'all', reason: 'operator report' });
    }
  });

  it('TenantMiddleware on an @AllTenants route refuses a tenant-bound credential behind a link principal', async () => {
    const acme = token('acme');
    const link: Principal = { type: 'link', id: 'unresolved', authenticated: true, source: 'link', companions: [{ type: acme.type, id: acme.id }], attributes: {} };
    const ctx = { req: { hostname: 'localhost', headers: {}, params: {} }, res: {}, storage: { Principal: link, AuthnPrincipal: acme } } as unknown as IMiddlewareContext;
    expect(await outcome((await app.container.resolve(TenantMiddleware, [{ tenancy: 'all', reason: 'operator report' }])).onBefore(ctx))).to.equal('refused 404');
    expect(ctx.storage).to.not.have.property('Tenant');
  });

  it('TenantMiddleware where a tenant is required refuses a session of another tenant behind a link principal', async () => {
    const globex = session('globex');
    const link: Principal = { type: 'link', id: 'unresolved', authenticated: true, source: 'link', companions: [{ type: globex.type, id: globex.id }], attributes: { tenants: ['acme'] } };
    const ctx = { req: { hostname: 'localhost', headers: { 'x-tenant': 'acme' }, params: {} }, res: {}, storage: { Principal: link, AuthnPrincipal: globex } } as unknown as IMiddlewareContext;
    expect(await outcome((await app.container.resolve(TenantMiddleware)).onBefore(ctx))).to.equal('refused 404');
    expect(ctx.storage).to.not.have.property('Tenant');
  });

  it('a recovered socket is let through only while its tenant is admitted and its session bound to it', async () => {
    const sockets = await app.container.resolve(TenantSocketContext);
    const inAcme = { Tenant: { kind: 'tenant', tenant: { id: 'acme' } } };

    expect(app.container.isResolved(TenantSocketSweep)).to.equal(false);
    expect(await sockets.restorable(inAcme, session('acme'))).to.equal(true);
    expect(app.container.isResolved(TenantSocketSweep)).to.equal(true);
    expect(await sockets.restorable(inAcme, session('globex'))).to.equal(false);
    expect(await sockets.restorable({ Tenant: { kind: 'tenant', tenant: { id: 'frozen' } } }, session('frozen'))).to.equal(false);
    expect(await sockets.restorable({}, session())).to.equal(true);
    expect(await sockets.restorable(inAcme, token('acme'))).to.equal(true);
    expect(await sockets.restorable(inAcme, token('globex', ['acme', 'globex']))).to.equal(false);
  });
});

describe('a session on a real socket handshake', function () {
  this.timeout(60000);

  let sockets: SocketApp;

  before(async () => {
    sockets = await startSocketApp(undefined);
    (await seedTenants()).add({ id: 'globex' });
  });

  after(async () => {
    await sockets.close();
  });

  it('connects in the tenant the session is bound to and is refused in another one or with no binding', async () => {
    expect(await handshakeOutcome(sockets.connect({ sessionTenant: 'acme', tenant: 'acme' }))).to.equal('connected');
    expect(await handshakeOutcome(sockets.connect({ sessionTenant: 'acme', tenant: 'globex' }))).to.include({ code: 'not_found' });
    expect(await handshakeOutcome(sockets.connect({ sessionTenant: '', tenant: 'acme' }))).to.include({ code: 'not_found' });
  });

  it('connects a token in the tenant it is bound to, refuses it in another one, and lets one bound to none through', async () => {
    expect(await handshakeOutcome(sockets.connect({ tokenTenant: 'acme', tenant: 'acme' }))).to.equal('connected');
    expect(await handshakeOutcome(sockets.connect({ tokenTenant: 'acme', tenant: 'globex' }))).to.include({ code: 'not_found' });
    expect(await handshakeOutcome(sockets.connect({ tokenTenant: '', tenant: 'globex' }))).to.equal('connected');
  });
});

// BET7-G-F18: from the issuer to the refusal, with no binding written by the test.
describe('a session issued by DefaultSessionIssuer inside a tenant', () => {
  // The restored facts object itself: the session resolver and the shipped UserPrincipalFactory hand it on unchanged.
  const principalOf = (facts: AuthnFacts): Principal => ({ ...user('alice', { tenants: ['acme', 'globex'] }), authn: facts });

  let app: TestApp;

  before(async () => {
    app = await createTestApp({ bootstrap: false, config: { logger: SILENT_LOGGER, tenancy: { registry: 'MemoryTenantRegistry' }, authn: { session: SESSION } } });
    (await seedTenants()).add({ id: 'globex' });
  });

  after(async () => {
    await app?.dispose();
  });

  it('is admitted in its tenant and refused in another active tenant; one issued outside any tenant is refused', async () => {
    const issuer = await app.container.resolve(DefaultSessionIssuer);
    const inAcme = await runInTenant('acme', () => issuer.issue(alice, signedIn()));
    const outside = await issuer.issue(alice, signedIn());
    const acmeFacts = (await issuer.restore(inAcme.id))?.facts;
    const noneFacts = (await issuer.restore(outside.id))?.facts;
    if (acmeFacts === undefined || noneFacts === undefined) throw new Error('the issued sessions were not restored');
    const mount = () => app.container.resolve(TenantMiddleware);

    expect(await outcome((await mount()).onBefore(context(principalOf(acmeFacts), 'acme')))).to.equal('admitted');
    expect(await outcome((await mount()).onBefore(context(principalOf(acmeFacts), 'globex')))).to.equal('refused 404');
    expect(await outcome((await mount()).onBefore(context(principalOf(noneFacts), 'acme')))).to.equal('refused 404');
  });
});

/** `x-session: <raw id>` is a session the issuer restores, as authn-http's session resolver would; `x-token` a principal without one. */
class SessionPrincipal extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 10;
  }

  public async onBefore({ req, storage }: IMiddlewareContext): Promise<void> {
    const members = { tenants: ['acme', 'acme2', 'globex'] };
    const id = req.headers['x-session'];
    if (typeof id === 'string') {
      const restored = await (await DI.resolve(DefaultSessionIssuer)).restore(id);
      if (restored) Reflect.set(storage, 'Principal', { ...user('alice', members), authn: restored.facts });
    }
    const bound = req.headers['x-token'];
    if (typeof bound === 'string') Reflect.set(storage, 'Principal', token(bound === '' ? undefined : bound, members.tenants));
  }
}

/** One row per tenant: what a request admitted in that tenant reads. */
const NOTES: Readonly<Record<string, string>> = { acme: 'acme note', globex: 'globex note' };

@BasePath('s')
class SessionRoutes extends BaseController {
  @Get('note')
  public note() {
    return new Ok({ note: NOTES[currentTenant()?.id ?? ''] ?? 'none' });
  }

  @Get('who')
  public who() {
    return new Ok({});
  }

  @NoTenant()
  @Get('open')
  public open() {
    return new Ok({});
  }

  @AllTenants('operator note report')
  @Get('notes')
  public notes() {
    return new Ok({ notes: Object.values(NOTES) });
  }
}

const serverConfiguration = class SessionTenancyConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    const provider = (name: string) => ({ service: 'fsNative', name, basePath: tmpdir() });
    this.Config = {
      system: { dirs: { controllers: [] } },
      fs: {
        defaultProvider: 'fs-temp',
        providers: [provider('fs-temp'), provider('__file_upload_default_provider__'), provider('__fs_http_templates__'), provider('__fs_controller_cache__'), provider('__fs_http_response_templates__')],
      },
      logger: SILENT_LOGGER,
      http: { port: 0, middlewares: [], AcceptHeaders: 1 | 2, routes: { middlewares: ['TenantMiddleware'] } },
      tenancy: { registry: 'MemoryTenantRegistry', http: { baseDomains: ['127.0.0.1'] } },
      authn: { session: SESSION },
    };
    // The tree is replaced after the boot check: fill the tenancy defaults as that check does.
    this.validateModule(TENANCY_CONFIGURATION_SCHEMA);
  }
};

describe('a session on a real request', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let port = 0;

  before(async () => {
    app = await createTestApp({
      configuration: serverConfiguration,
      register: (c) => {
        c.register(SessionRoutes).as(BaseController);
        c.register(SessionPrincipal).as(ServerMiddleware);
      },
      resolve: [fsService, Controllers],
      bootTimeout: 50000,
    });
    const registry = await seedTenants();
    registry.add({ id: 'acme2', domains: ['shop.acme2.example'] });
    registry.add({ id: 'globex', domains: ['shop.globex.example'] });
    const http = await app.resolve(HttpServer);
    await http.start();
    port = (http.Server.address() as AddressInfo).port;
  });

  after(async () => {
    await DI.get(HttpServer)?.stop();
    await app?.dispose();
  });

  const read = (path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request({ method: 'GET', host: '127.0.0.1', port, path, headers: { accept: 'application/json', ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
  const get = async (path: string, headers: Record<string, string>): Promise<number> => (await read(path, headers)).status;
  const issue = async (tenant?: string): Promise<string> => {
    const issuer = await DI.resolve(DefaultSessionIssuer);
    return (tenant === undefined ? await issuer.issue(alice, signedIn()) : await runInTenant(tenant, () => issuer.issue(alice, signedIn()))).id;
  };

  it('is admitted only in the tenant it was issued in, never in one whose id it is a prefix of', async () => {
    const inAcme = await issue('acme');

    expect(await get('/s/who', { host: 'shop.acme.example', 'x-session': inAcme })).to.equal(200);
    expect(await get('/s/who', { host: 'shop.acme2.example', 'x-session': inAcme })).to.equal(404);
    expect(await get('/s/who', { host: 'shop.globex.example', 'x-session': inAcme })).to.equal(404);
  });

  it('is compared with the admitted tenant, whatever tenant header the client sends', async () => {
    const inGlobex = await issue('globex');

    expect(await get('/s/who', { 'x-tenant': 'acme', 'x-session': inGlobex })).to.equal(404);
    expect(await get('/s/who', { 'x-tenant': 'globex', 'x-session': inGlobex })).to.equal(200);
  });

  it('refuses inside a tenant a session issued outside any, and lets it on a route without a tenant', async () => {
    const outside = await issue();

    expect(await get('/s/who', { host: 'shop.acme.example', 'x-session': outside })).to.equal(404);
    expect(await get('/s/open', { 'x-session': outside })).to.equal(200);
  });

  it('does not check a token bound to no tenant', async () => {
    expect(await get('/s/who', { host: 'shop.acme.example', 'x-token': '' })).to.equal(200);
  });

  it("admits a token only in the tenant it was created in: it never reads another tenant's row", async () => {
    const inAcme = await read('/s/note', { host: 'shop.acme.example', 'x-token': 'acme' });
    const inGlobex = await read('/s/note', { host: 'shop.globex.example', 'x-token': 'acme' });

    expect(inAcme.status).to.equal(200);
    expect(inAcme.body).to.include('acme note');
    expect(inGlobex.status, inGlobex.body).to.equal(404);
    expect(inGlobex.body).to.not.include('globex note');
    expect((await read('/s/note', { host: 'shop.globex.example', 'x-token': 'globex' })).body).to.include('globex note');
  });

  it("refuses on an @AllTenants route a session or token bound to one tenant: it never reads another tenant's row there", async () => {
    const inAcme = await issue('acme');

    const refused: Record<string, string>[] = [{ 'x-token': 'acme' }, { 'x-session': inAcme }, { host: 'shop.acme.example', 'x-token': 'acme' }];
    for (const headers of refused) {
      const reply = await read('/s/notes', headers);
      expect(reply.status, JSON.stringify(headers)).to.equal(404);
      expect(reply.body, JSON.stringify(headers)).to.not.include('globex note');
    }
  });

  it('admits on an @AllTenants route a session or token bound to all tenants or to none', async () => {
    const outside = await issue();

    const admitted: Record<string, string>[] = [{ 'x-token': '*' }, { 'x-token': '' }, { 'x-session': outside }];
    for (const headers of admitted) {
      const reply = await read('/s/notes', headers);
      expect(reply.status, JSON.stringify(headers)).to.equal(200);
      expect(reply.body, JSON.stringify(headers)).to.include('globex note');
    }
  });

  it('refuses a token bound to all tenants or to a suspended tenant, whatever tenant header it sends', async () => {
    expect(await get('/s/note', { host: 'shop.acme.example', 'x-token': '*' })).to.equal(404);
    expect(await get('/s/note', { 'x-tenant': 'frozen', 'x-token': 'frozen' })).to.equal(404);
    expect(await get('/s/note', { 'x-tenant': 'acme', 'x-token': 'globex' })).to.equal(404);
  });
});
