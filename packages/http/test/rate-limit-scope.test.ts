import 'mocha';
import { expect } from 'chai';
import { Configuration, ConfigurationBranchProvider, ConfigurationBranchResolver, bindConfigurationContainer } from '@spinajs/configuration';
import { DataValidator } from '@spinajs/validation';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { IdempotencyScopePart, MemoryThrottleStore, RateLimitMiddleware } from '../src/index.js';
import type { IController, IRateLimitOptions, IRoute } from '../src/index.js';
import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';

const ROUTE = { InternalType: 'post', Method: 'export' } as unknown as IRoute;
const CONTROLLER = {} as IController;

/** A part read from the store as given, so a test can hand it what no tenant id may contain. */
class StorePart extends IdempotencyScopePart {
  constructor(
    private readonly kind: string,
    private readonly field: string,
  ) {
    super();
  }

  public partOf(store: object): string | undefined {
    const value: unknown = Reflect.get(store, this.field);
    return typeof value === 'string' ? `${this.kind}:${value}` : undefined;
  }
}

const tenantPart = () => new StorePart('tenant', 'tenantId');
const apiKeyPart = () => new StorePart('apikey', 'apiKey');
const clientPart = () => new StorePart('client', 'client');

class RecordingStore extends MemoryThrottleStore {
  public readonly keys: string[] = [];

  public override increment(key: string, windowSeconds: number) {
    this.keys.push(key);
    return super.increment(key, windowSeconds);
  }
}

const EXPORT_BRANCH = 'test:export';

class ExportLimitResolver extends ConfigurationBranchResolver {
  public readonly priority = 100;

  public current(): string | undefined {
    return EXPORT_BRANCH;
  }
}

/** Lists the root `app` and answers what the test sets as the values of the always active branch. */
class ExportLimitBranch extends ConfigurationBranchProvider {
  public static current: ReadonlyMap<string, unknown> | undefined;
  private static readonly ROOTS: ReadonlySet<string> = new Set(['app']);

  public attach(): void {}

  public roots(): ReadonlySet<string> {
    return ExportLimitBranch.ROOTS;
  }

  public provides(branch: string): boolean {
    return branch === EXPORT_BRANCH;
  }

  public valuesOf(): ReadonlyMap<string, unknown> | undefined {
    return ExportLimitBranch.current;
  }
}

const apps: TestApp[] = [];

async function limit(options: IRateLimitOptions, setup: { parts?: IdempotencyScopePart[]; branch?: boolean; config?: Record<string, unknown> } = {}) {
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    schemas: [HTTP_CONFIGURATION_SCHEMA],
    config: setup.config ?? {},
    register: (container) => {
      if (setup.branch) {
        container.register(ExportLimitResolver).as(ConfigurationBranchResolver);
        container.register(ExportLimitBranch).as(ConfigurationBranchProvider);
      }
    },
  });
  apps.push(app);
  const mw = new RateLimitMiddleware(options);
  bindConfigurationContainer(mw, app.container);
  const store = new RecordingStore();
  Object.defineProperty(mw, 'Validator', { value: await app.container.resolve(DataValidator) });
  Object.defineProperty(mw, 'Configuration', { value: await app.container.resolve(Configuration) });
  Object.defineProperty(mw, 'Store', { value: store });
  Object.defineProperty(mw, 'ScopeParts', { value: setup.parts ?? [] });
  await mw.onRegister(ROUTE, '/export');
  return { mw, store, app };
}

async function run(mw: RateLimitMiddleware, storage: Record<string, unknown>): Promise<number | 'passed'> {
  const res = {
    set() {
      return this;
    },
  };
  const answer = await mw.onBefore({ req: { socket: {} } as never, res: res as never, storage: storage as never });
  return answer ? answer.statusCode : 'passed';
}

describe('rate-limit scope parts', () => {
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.dispose();
    ExportLimitBranch.current = undefined;
  });

  it('without a scope part the key is the key of a limit without parts', async () => {
    const { mw, store } = await limit({ limit: 5, windowSeconds: 60 });

    await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' });

    expect(store.keys).to.deep.equal(['rate:POST /export:5/60:ip:1.2.3.4']);
  });

  it("adds the tenant's part to the key, so tenants never share a counter", async () => {
    const { mw, store } = await limit({ limit: 1, windowSeconds: 60 }, { parts: [tenantPart()] });

    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal(429);
    expect(await run(mw, { realIp: '1.2.3.4' })).to.equal('passed');
    expect(store.keys[0]).to.equal('rate:POST /export:1/60:tenant%3Aacme:ip:1.2.3.4');
    expect(store.keys[3]).to.equal('rate:POST /export:1/60:ip:1.2.3.4');
  });

  it("keeps an application's parts out of the key and writes the tenant's encoded", async () => {
    const { mw, store } = await limit({ limit: 1, windowSeconds: 60 }, { parts: [tenantPart(), apiKeyPart(), clientPart()] });

    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme', apiKey: '1', client: '2' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme', apiKey: '1:client:2' })).to.equal(429);
    // a prefix of another id, and the characters of the encoding itself
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme2' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'a:b/c%3A' })).to.equal('passed');
    expect(store.keys).to.deep.equal([
      'rate:POST /export:1/60:tenant%3Aacme:ip:1.2.3.4',
      'rate:POST /export:1/60:tenant%3Aacme:ip:1.2.3.4',
      'rate:POST /export:1/60:tenant%3Aacme2:ip:1.2.3.4',
      'rate:POST /export:1/60:tenant%3Aa%3Ab%2Fc%253A:ip:1.2.3.4',
    ]);
  });

  it('shared: true leaves the scope parts out, so one client is counted once across tenants', async () => {
    const { mw, store } = await limit({ limit: 1, windowSeconds: 60, shared: true }, { parts: [tenantPart()] });

    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal(429);
    expect(store.keys).to.deep.equal(['rate:POST /export:1/60:ip:1.2.3.4', 'rate:POST /export:1/60:ip:1.2.3.4']);
  });

  it("by: 'tenant' counts a whole tenant, and a request with no tenant per address", async () => {
    const { mw, store } = await limit({ limit: 1, windowSeconds: 60, by: 'tenant' }, { parts: [tenantPart()] });

    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '2.2.2.2', tenantId: 'acme' })).to.equal(429);
    expect(await run(mw, { realIp: '2.2.2.2', tenantId: 'globex' })).to.equal('passed');
    expect(await run(mw, { realIp: '3.3.3.3' })).to.equal('passed');
    expect(await run(mw, { realIp: '4.4.4.4' })).to.equal('passed');
    expect(await run(mw, { realIp: '4.4.4.4' })).to.equal(429);
    expect(store.keys.slice(0, 4)).to.deep.equal(['rate:POST /export:1/60:tenant%3Aacme', 'rate:POST /export:1/60:tenant%3Aacme', 'rate:POST /export:1/60:tenant%3Aglobex', 'rate:POST /export:1/60:ip:3.3.3.3']);
  });

  it("by: 'tenant' is one counter per tenant whatever other part a request carries", async () => {
    const { mw } = await limit({ limit: 1, windowSeconds: 60, by: 'tenant' }, { parts: [tenantPart(), apiKeyPart()] });

    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'acme', apiKey: 'k1' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'acme', apiKey: 'k2' })).to.equal(429);
    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'acme' })).to.equal(429);
  });

  it("by: 'tenant' with shared: true still counts per tenant", async () => {
    const { mw } = await limit({ limit: 1, windowSeconds: 60, by: 'tenant', shared: true }, { parts: [tenantPart()] });

    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.1.1.1', tenantId: 'globex' })).to.equal('passed');
    expect(await run(mw, { realIp: '2.2.2.2', tenantId: 'acme' })).to.equal(429);
  });

  it("a part other than the tenant never splits an address's or a principal's counter", async () => {
    const byAddress = (await limit({ limit: 1, windowSeconds: 60 }, { parts: [tenantPart(), apiKeyPart()] })).mw;
    const byPrincipal = (await limit({ limit: 1, windowSeconds: 60, by: 'principal' }, { parts: [tenantPart(), apiKeyPart()] })).mw;
    const alice = { type: 'user', id: 'alice', authenticated: true };

    expect(await run(byAddress, { realIp: '1.1.1.1', tenantId: 'acme', apiKey: 'k1' })).to.equal('passed');
    expect(await run(byAddress, { realIp: '1.1.1.1', tenantId: 'acme', apiKey: 'k2' })).to.equal(429);
    expect(await run(byPrincipal, { realIp: '1.1.1.1', tenantId: 'acme', apiKey: 'k1', Principal: alice })).to.equal('passed');
    expect(await run(byPrincipal, { realIp: '2.2.2.2', tenantId: 'acme', apiKey: 'k2', Principal: alice })).to.equal(429);
  });

  it("a key wins over by: 'tenant', inside the tenant's part", async () => {
    const { mw, store } = await limit({ limit: 1, windowSeconds: 60, by: 'tenant', key: () => 'k' }, { parts: [tenantPart()] });

    await run(mw, { realIp: '1.1.1.1', tenantId: 'acme' });

    expect(store.keys).to.deep.equal(['rate:POST /export:1/60:tenant%3Aacme:key:k']);
  });

  it('keys a branched limit by the numbers read for the request', async () => {
    const config = { app: { rateLimit: { export: { limit: 1, windowSeconds: 60 } } } };
    const { mw, store } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { branch: true, config });

    ExportLimitBranch.current = new Map<string, unknown>([['app.rateLimit.export', { limit: 2, windowSeconds: 30 }]]);
    await run(mw, { realIp: '1.2.3.4' });

    expect(store.keys).to.deep.equal(['rate:POST /export:2/30:ip:1.2.3.4']);
  });

  it("accepts by: 'tenant' from configuration", async () => {
    const config = { app: { rateLimit: { export: { limit: 1, windowSeconds: 60, by: 'tenant' } } } };
    const { mw } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { parts: [tenantPart()], config });

    expect(mw.by).to.equal('tenant');
  });

  it('reads a branched limit on every request', async () => {
    const config = { app: { rateLimit: { export: { limit: 1, windowSeconds: 60 } } } };
    const { mw } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { parts: [tenantPart()], branch: true, config });

    ExportLimitBranch.current = new Map<string, unknown>([['app.rateLimit.export', { limit: 2, windowSeconds: 60 }]]);
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal(429);

    ExportLimitBranch.current = undefined;
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal(429);
  });

  it('mounts a branched limit the app turned off, so a branch keeps its own', async () => {
    const config = { app: { rateLimit: { export: false } } };
    const { mw } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { parts: [tenantPart()], branch: true, config });

    expect(mw.isEnabled(ROUTE, CONTROLLER)).to.equal(true);

    ExportLimitBranch.current = new Map<string, unknown>([['app.rateLimit.export', { limit: 1, windowSeconds: 60 }]]);
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'acme' })).to.equal(429);

    ExportLimitBranch.current = undefined;
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4', tenantId: 'globex' })).to.equal('passed');
  });

  it('does not mount a limit that is off and not branched', async () => {
    const { mw } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { config: { app: { rateLimit: { export: false } } } });

    expect(mw.isEnabled(ROUTE, CONTROLLER)).to.equal(false);
  });

  it('reads a limit that is not branched once, when the route mounts', async () => {
    const config = { app: { rateLimit: { export: { limit: 1, windowSeconds: 60 } } } };
    const { mw, app } = await limit({ config: 'app.rateLimit.export', default: { limit: 100, windowSeconds: 60 } }, { config });

    app.config.set('app.rateLimit.export', { limit: 5, windowSeconds: 60 });

    expect(await run(mw, { realIp: '1.2.3.4' })).to.equal('passed');
    expect(await run(mw, { realIp: '1.2.3.4' })).to.equal(429);
  });
});
