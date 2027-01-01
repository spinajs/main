import 'mocha';
import { expect } from 'chai';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { BaseController, BasePath, Controllers, Get, HttpServer, IdempotencyScopePart, Ok, RateLimit, ServerMiddleware, idempotencyScopeParts } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';
import { TENANCY_CONFIGURATION_SCHEMA } from '@spinajs/tenancy';
import type { MemoryTenantRegistry } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MemoryThrottleStore, ThrottleStore } from '@spinajs/throttle';
import { AllTenants, NoTenant } from '../src/index.js';
import { seedTenants, tenancyHttpApp } from './support/source.js';

const limiterSaw: unknown[] = [];

class RecordingThrottleStore extends MemoryThrottleStore {
  public static readonly keys: string[] = [];

  public override increment(key: string, windowSeconds: number) {
    RecordingThrottleStore.keys.push(key);
    return super.increment(key, windowSeconds);
  }
}

/** What an application might register for its idempotency keys: the API key the request was signed with. */
class ApiKeyPart extends IdempotencyScopePart {
  public partOf(store: object): string | undefined {
    const key: unknown = Reflect.get(store, 'ApiKey');
    return typeof key === 'string' ? `apikey:${key}` : undefined;
  }
}

/** `x-user: <id>` is an authenticated member of acme; `x-api-key` stands in for a verified API key. */
class HeaderPrincipal extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 10;
  }

  public onBefore({ req, storage }: IMiddlewareContext): void {
    const id = req.headers['x-user'];
    if (typeof id === 'string') {
      Reflect.set(storage, 'Principal', { type: 'user', id, authenticated: true, source: 'test', attributes: { tenants: ['acme', 'a:b'] } });
    }
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey === 'string') Reflect.set(storage, 'ApiKey', apiKey);
  }
}

const tenantIn = (ctx: IMiddlewareContext): undefined => {
  limiterSaw.push(Reflect.get(ctx.storage, 'Tenant') ?? null);
  return undefined;
};

@BasePath('limits')
class LimitRoutes extends BaseController {
  @Get('probe')
  @RateLimit({ limit: 100, windowSeconds: 60, key: tenantIn })
  public probe() {
    return new Ok({});
  }

  @Get('tenant')
  @RateLimit({ limit: 2, windowSeconds: 60, by: 'tenant' })
  public tenant() {
    return new Ok({});
  }

  @Get('perTenant')
  @RateLimit({ limit: 1, windowSeconds: 60, by: 'tenant' })
  public perTenant() {
    return new Ok({});
  }

  @Get('ip')
  @RateLimit({ limit: 1, windowSeconds: 60 })
  public ip() {
    return new Ok({});
  }

  @Get('principal')
  @RateLimit({ limit: 1, windowSeconds: 60, by: 'principal' })
  public principal() {
    return new Ok({});
  }

  @Get('shared')
  @RateLimit({ limit: 1, windowSeconds: 60, shared: true })
  public shared() {
    return new Ok({});
  }

  @NoTenant()
  @Get('open')
  @RateLimit({ limit: 1, windowSeconds: 60, by: 'tenant' })
  public open() {
    return new Ok({});
  }

  @AllTenants('status page')
  @Get('all')
  @RateLimit({ limit: 1, windowSeconds: 60, by: 'tenant' })
  public all() {
    return new Ok({});
  }
}

const configuration = class RateLimitTenancyConfiguration extends FrameworkConfiguration {
  public async load(): Promise<void> {
    await super.load();
    const provider = (name: string) => ({ service: 'fsNative', name, basePath: tmpdir() });
    this.Config = {
      system: { dirs: { controllers: [] } },
      fs: {
        defaultProvider: 'fs-temp',
        providers: [provider('fs-temp'), provider('__file_upload_default_provider__'), provider('__fs_http_templates__'), provider('__fs_controller_cache__'), provider('__fs_http_response_templates__')],
      },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '${message}' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      // loopback is trusted, so X-Forwarded-For gives each test client an address of its own
      http: { port: 0, middlewares: [], AcceptHeaders: 1 | 2, trustProxy: 'loopback', routes: { middlewares: ['TenantMiddleware'] } },
      tenancy: { registry: 'MemoryTenantRegistry', http: { baseDomains: ['127.0.0.1'] } },
    };
    // The tree is replaced after the boot check: fill the tenancy defaults as that check does.
    this.validateModule(TENANCY_CONFIGURATION_SCHEMA);
  }
};

describe('@RateLimit of a request in a tenant', function () {
  this.timeout(60000);

  let app: TestApp | undefined;
  let registry: MemoryTenantRegistry | undefined;
  let port = 0;

  before(async () => {
    app = await createTestApp({
      configuration,
      register: (c) => {
        c.register(LimitRoutes).as(BaseController);
        c.register(HeaderPrincipal).as(ServerMiddleware);
        c.register(RecordingThrottleStore).as(ThrottleStore);
        c.register(ApiKeyPart).as(IdempotencyScopePart);
      },
      resolve: [fsService, Controllers],
      bootTimeout: 50000,
    });
    registry = await seedTenants();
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

  beforeEach(() => {
    limiterSaw.length = 0;
    RecordingThrottleStore.keys.length = 0;
  });

  // node:http rather than fetch: the Host header is set by hand.
  const get = (path: string, client: string, headers: Record<string, string> = {}): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = request({ method: 'GET', host: '127.0.0.1', port, path, headers: { accept: 'application/json', 'x-forwarded-for': client, ...headers } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
  const host = (tenant: string) => ({ host: `shop.${tenant}.example` });

  it('computes its key after the tenant middleware resolved the tenant', async () => {
    expect(await get('/limits/probe', '10.0.0.1', host('acme'))).to.equal(200);
    expect(limiterSaw).to.deep.equal([{ kind: 'tenant', tenant: { id: 'acme' } }]);
  });

  it("by: 'tenant' gives every tenant its own budget, an id that is a prefix of another included", async () => {
    const statuses = [
      await get('/limits/tenant', '10.0.1.1', host('acme')),
      await get('/limits/tenant', '10.0.1.2', host('acme')),
      await get('/limits/tenant', '10.0.1.3', host('acme2')),
      await get('/limits/tenant', '10.0.1.4', host('acme')),
      await get('/limits/tenant', '10.0.1.5', host('acme2')),
      await get('/limits/tenant', '10.0.1.6', host('acme2')),
    ];

    expect(statuses).to.deep.equal([200, 200, 200, 429, 200, 429]);
    expect(RecordingThrottleStore.keys.map((key) => key.slice(key.lastIndexOf(':') + 1))).to.deep.equal(['tenant%3Aacme', 'tenant%3Aacme', 'tenant%3Aacme2', 'tenant%3Aacme', 'tenant%3Aacme2', 'tenant%3Aacme2']);
  });

  it('keeps the counters of tenants apart on a limit per address', async () => {
    expect(await get('/limits/ip', '10.0.2.1', host('acme'))).to.equal(200);
    expect(await get('/limits/ip', '10.0.2.1', host('acme2'))).to.equal(200);
    expect(await get('/limits/ip', '10.0.2.1', host('acme'))).to.equal(429);
    expect(RecordingThrottleStore.keys[0]).to.match(/:tenant%3Aacme:ip:10\.0\.2\.1$/);
  });

  it('never counts an id no tenant may have: the registry refuses it and a request naming it is refused before the limit', async () => {
    for (const id of ['a:b', 'a/b', 'a%3Ab', 'Acme']) {
      expect(() => registry?.add({ id }), id).to.throw();
    }

    expect(await get('/limits/tenant', '10.0.3.1', { 'x-user': 'alice', 'x-tenant': 'a:b' })).to.equal(404);
    expect(RecordingThrottleStore.keys).to.deep.equal([]);
  });

  it("counts the tenant the resolvers admitted, not a tenant header the caller adds", async () => {
    expect(await get('/limits/perTenant', '10.0.4.1', host('globex'))).to.equal(200);
    const spoofed = await get('/limits/perTenant', '10.0.4.2', { ...host('globex'), 'x-tenant': 'acme' });
    const member = await get('/limits/perTenant', '10.0.4.3', { 'x-user': 'alice', 'x-tenant': 'globex' });

    expect([spoofed, member]).to.deep.equal([429, 404]);
    expect(RecordingThrottleStore.keys).to.have.length(2);
    expect(RecordingThrottleStore.keys.every((key) => key.endsWith(':tenant%3Aglobex'))).to.equal(true);
  });

  it("refuses a request with no tenant before the limit, counts one per address on a @NoTenant route, and one bucket across all tenants", async () => {
    expect(await get('/limits/perTenant', '10.0.5.1')).to.equal(404);
    expect(RecordingThrottleStore.keys).to.deep.equal([]);

    expect(await get('/limits/open', '10.0.5.2')).to.equal(200);
    expect(await get('/limits/open', '10.0.5.2', host('acme'))).to.equal(429);
    expect(await get('/limits/open', '10.0.5.3')).to.equal(200);
    expect(RecordingThrottleStore.keys.slice(0, 2)).to.satisfy((keys: string[]) => keys.every((key) => key.endsWith(':ip:10.0.5.2')));

    expect(await get('/limits/all', '10.0.5.4')).to.equal(200);
    expect(await get('/limits/all', '10.0.5.5', host('acme'))).to.equal(429);
    expect(RecordingThrottleStore.keys[4]).to.match(/:tenant%3A\*$/);
  });

  it("splits no budget by another registered part: not a tenant's, not an address's", async () => {
    expect(await get('/limits/perTenant', '10.0.6.1', { ...host('acme2'), 'x-api-key': 'k1' })).to.equal(200);
    expect(await get('/limits/perTenant', '10.0.6.1', { ...host('acme2'), 'x-api-key': 'k2' })).to.equal(429);

    expect(await get('/limits/ip', '10.0.6.2', { ...host('acme2'), 'x-api-key': 'k1' })).to.equal(200);
    expect(await get('/limits/ip', '10.0.6.2', { ...host('acme2'), 'x-api-key': 'k2' })).to.equal(429);
    expect(RecordingThrottleStore.keys[2]).to.match(/\/limits\/ip:1\/60:tenant%3Aacme2:ip:10\.0\.6\.2$/);
  });

  it('gives a client that varies a registered part one budget per address and per principal, and tenants still apart', async () => {
    const values = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
    const byAddress: number[] = [];
    const byPrincipal: number[] = [];
    for (const value of values) byAddress.push(await get('/limits/ip', '10.0.8.1', { ...host('globex'), 'x-api-key': value }));
    for (const value of values) byPrincipal.push(await get('/limits/principal', '10.0.8.2', { ...host('acme'), 'x-user': 'carol', 'x-api-key': value }));
    const tenants = [await get('/limits/ip', '10.0.8.3', host('acme')), await get('/limits/ip', '10.0.8.3', host('acme')), await get('/limits/ip', '10.0.8.3', host('globex'))];

    expect(byAddress).to.deep.equal([200, 429, 429, 429, 429, 429]);
    expect(byPrincipal).to.deep.equal([200, 429, 429, 429, 429, 429]);
    expect(tenants).to.deep.equal([200, 429, 200]);
  });

  it('counts a principal inside its tenant, and a shared limit once across tenants', async () => {
    expect(await get('/limits/principal', '10.0.7.1', { 'x-user': 'alice', 'x-tenant': 'acme' })).to.equal(200);
    expect(await get('/limits/principal', '10.0.7.2', { 'x-user': 'alice', 'x-tenant': 'acme' })).to.equal(429);
    expect(RecordingThrottleStore.keys[0]).to.match(/:tenant%3Aacme:principal:user:alice$/);

    expect(await get('/limits/shared', '10.0.7.3', host('acme'))).to.equal(200);
    expect(await get('/limits/shared', '10.0.7.3', host('globex'))).to.equal(429);
    expect(RecordingThrottleStore.keys[2]).to.match(/\/limits\/shared:1\/60:ip:10\.0\.7\.3$/);
  });
});

// The part by: 'tenant' reads is the one TenantIdempotencyScope writes: this fails if it ever changes its prefix.
describe('the tenant part by: tenant reads', () => {
  let app: TestApp;

  before(async () => {
    app = await tenancyHttpApp();
  });

  after(async () => {
    await app?.dispose();
  });

  it('is written tenant:<id>, and tenant:* across all tenants', async () => {
    const parts = await app.container.resolve(Array.ofType(IdempotencyScopePart));

    expect(idempotencyScopeParts(parts, { Tenant: { kind: 'tenant', tenant: { id: 'acme' } } })).to.deep.equal(['tenant:acme']);
    expect(idempotencyScopeParts(parts, { Tenant: { kind: 'all', reason: 'report' } })).to.deep.equal(['tenant:*']);
  });
});
