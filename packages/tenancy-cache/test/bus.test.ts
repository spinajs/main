import 'mocha';
import { expect } from 'chai';
import { DI, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CACHE_METRICS, CacheService, InProcessTagBus, TagBus, cache, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Perf } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CachedTenantRegistry, TenancyServices, TenantChangeBus, TenantRegistry, tenantChanged, tenantRegistry } from '@spinajs/tenancy';
import { TagBusTenantChangeBus, tenantChangeTag } from '../src/index.js';
import type { TagTransport } from '../src/index.js';
import { CountingTenantRegistry, recordCalls, restoreCalls } from './support.js';

class RecordingBus extends TagBus {
  public static published: string[] = [];

  private readonly inner = new InProcessTagBus();

  public async publish(bumps: readonly TagBump[]): Promise<void> {
    RecordingBus.published.push(...bumps.map((bump) => bump.tag));
    await this.inner.publish(bumps);
  }

  public subscribe(fn: (bumps: readonly TagBump[]) => void): () => void {
    return this.inner.subscribe(fn);
  }
}

class FailingBus extends TagBus {
  public async publish(): Promise<void> {
    throw new Error('bus down');
  }

  public subscribe(): () => void {
    return () => undefined;
  }
}

/** A tag bus that can lose deliveries: the test reports the gap. */
class GapBus extends InProcessTagBus {
  public static gaps = new Set<() => void>();

  public override onGap(fn: () => void): () => void {
    GapBus.gaps.add(fn);
    return () => {
      GapBus.gaps.delete(fn);
    };
  }

  public static gap(): void {
    for (const fn of [...GapBus.gaps]) fn();
  }
}

/** Retries soon and records its warnings; its next `failures` attempts to reach the cache fail. */
@Singleton()
class FlakyCacheBus extends TagBusTenantChangeBus {
  public static failures = 0;
  public static connected = false;
  public static warnings: string[] = [];

  // Also the bound of an attempt: long enough for the cache to resolve on a slow machine.
  protected override retryMs = 50;

  protected override async transport(): Promise<TagTransport> {
    if (FlakyCacheBus.failures > 0) {
      FlakyCacheBus.failures -= 1;
      throw new Error('the cache is not started');
    }
    const transport = await super.transport();
    FlakyCacheBus.connected = true;
    return transport;
  }

  protected override warn(error: unknown, message: string): void {
    FlakyCacheBus.warnings.push(message);
    super.warn(error, message);
  }
}

/** A cache whose apply never answers. */
@Singleton()
class HangingCacheBus extends TagBusTenantChangeBus {
  protected override retryMs = 20;

  protected override async transport(): Promise<TagTransport> {
    const transport = await super.transport();
    return { bus: transport.bus, apply: () => new Promise<void>(() => undefined) };
  }
}

/** A cache that answers only once `open()` is called; until then every attempt to reach it waits. */
@Singleton()
class LateCacheBus extends TagBusTenantChangeBus {
  public static gate = Promise.withResolvers<void>();

  protected override retryMs = 20;

  protected override async transport(): Promise<TagTransport> {
    const transport = await super.transport();
    await LateCacheBus.gate.promise;
    return transport;
  }
}

const listenWarnings = (): number => FlakyCacheBus.warnings.filter((m) => m.includes('cannot listen')).length;

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done(), 'condition never became true').to.eq(true);
}

const TENANCY = { registry: 'CountingTenantRegistry', registryCacheMs: 60_000 };

function appWith(cacheConfig: Record<string, unknown> = {}, register?: (container: IContainer) => void): Promise<TestApp> {
  return createTestApp({
    config: { tenancy: TENANCY, cache: { ttlJitter: 0, ...cacheConfig } },
    register: (container) => {
      container.register(CountingTenantRegistry).as(TenantRegistry);
      register?.(container);
    },
  });
}

/** Reads acme and globex through the registry cache; answers how many of the reads reached the registry. */
async function lookups(): Promise<number> {
  const registry = await tenantRegistry();
  const before = CountingTenantRegistry.calls;
  await registry.get('acme');
  await registry.get('globex');
  return CountingTenantRegistry.calls - before;
}

const failedPublish = (calls: unknown[][]): boolean => calls.some((args) => JSON.stringify(args) === JSON.stringify([CACHE_METRICS.error, 1, { op: 'publish' }]));

describe('TagBusTenantChangeBus', () => {
  let app: TestApp | undefined;

  afterEach(async () => {
    restoreCalls();
    await app?.dispose();
    app = undefined;
    FlakyCacheBus.failures = 0;
    FlakyCacheBus.connected = false;
    FlakyCacheBus.warnings = [];
  });

  it('is the TenantChangeBus once the package is imported', async () => {
    app = await appWith();
    expect(await app.container.resolve(TenantChangeBus)).to.be.instanceOf(TagBusTenantChangeBus);
  });

  it('forgets a tenant another process changed, and every tenant on a change of all', async () => {
    app = await appWith();
    await lookups();
    expect(await lookups()).to.eq(0);
    const bus = (await app.resolve(CacheService)).bus;

    await bus.publish(stampBumps([tenantChangeTag('acme')]));
    expect(await lookups()).to.eq(1);

    await bus.publish(stampBumps([tenantChangeTag()]));
    expect(await lookups()).to.eq(2);
  });

  it('forgets every tenant when the tag bus may have lost deliveries, until it is disposed', async () => {
    app = await appWith({ bus: GapBus.name }, (container) => container.register(GapBus).as(TagBus));
    await lookups();
    expect(await lookups()).to.eq(0);
    const heard: Array<string | undefined> = [];
    (await app.container.resolve(TenantChangeBus)).subscribe((change) => heard.push(change.tenant));

    GapBus.gap();
    expect(await lookups()).to.eq(2);

    await app.dispose();
    app = undefined;
    GapBus.gap();
    expect(heard).to.deep.eq([undefined]);
  });

  it('ignores a bump whose tag names no tenant', async () => {
    app = await appWith();
    await lookups();
    const bus = (await app.resolve(CacheService)).bus;

    await bus.publish(stampBumps(['tenancy:registry:Not-An-Id', 'tenancy:registry:', 'tenancy:registryacme', 'any:invoice']));

    expect(await lookups()).to.eq(0);
  });

  it('publishes tenancy:registry:<id> on the cache bus, and tenancy:registry:* for every tenant', async () => {
    RecordingBus.published = [];
    app = await appWith({ bus: RecordingBus.name }, (container) => container.register(RecordingBus).as(TagBus));
    await lookups();

    await tenantChanged('acme');
    await tenantChanged();

    expect(RecordingBus.published).to.deep.eq(['tenancy:registry:acme', 'tenancy:registry:*']);
  });

  it('skips the echo of its own change: this process forgets the tenant once', async () => {
    app = await appWith();
    await lookups();
    const invalidate = recordCalls((await app.resolve(TenancyServices)).registry, 'invalidate');

    await tenantChanged('acme');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(invalidate).to.deep.eq([['acme']]);
  });

  it('still forgets the tenant in this process when the cache bus fails, and counts the failure', async () => {
    const count = recordCalls(Perf, 'count');
    app = await appWith({ bus: FailingBus.name }, (container) => container.register(FailingBus).as(TagBus));
    await lookups();

    await tenantChanged('acme');

    expect(await lookups()).to.eq(1);
    expect(failedPublish(count)).to.eq(true);
  });

  it('drops an application entry tagged with the tenant change tag', async () => {
    app = await appWith();
    await cache().set('plan of acme', 'gold', { ttl: '1m', tags: [tenantChangeTag('acme')] });
    await cache().set('plan of globex', 'silver', { ttl: '1m', tags: [tenantChangeTag('globex')] });

    await tenantChanged('acme');

    expect([await cache().get('plan of acme'), await cache().get('plan of globex')]).to.deep.eq([undefined, 'silver']);
  });

  it('reaches this process only while the cache cannot be resolved', async () => {
    app = await appWith({ bus: 'NoSuchBus' });
    await lookups();

    await tenantChanged('acme');

    expect(await lookups()).to.eq(1);
  });

  it('a process that could not reach the cache retries until it listens, then forgets every tenant once', async () => {
    FlakyCacheBus.failures = 2;
    // On the prototype, before TenancyServices builds its registry: the record must see the call made when the bus connects.
    const invalidate = recordCalls(CachedTenantRegistry.prototype, 'invalidate');
    app = await appWith({}, (container) => container.register(FlakyCacheBus).as(TenantChangeBus));
    await lookups();
    await until(() => FlakyCacheBus.connected && invalidate.length > 0);
    const bus = (await app.resolve(CacheService)).bus;

    // What other processes changed during the deaf period was missed: every tenant is read again.
    expect(invalidate).to.deep.eq([[undefined]]);
    expect(await lookups()).to.eq(2);

    await bus.publish(stampBumps([tenantChangeTag('acme')]));

    expect(listenWarnings()).to.eq(2);
    expect(await lookups()).to.eq(1);
  });

  it('lets a tenant change resolve when the cache does not answer, and counts it as a failed publish', async () => {
    const count = recordCalls(Perf, 'count');
    app = await appWith({}, (container) => container.register(HangingCacheBus).as(TenantChangeBus));
    await lookups();

    await tenantChanged('acme');

    expect(await lookups()).to.eq(1);
    expect(failedPublish(count)).to.eq(true);
  });

  it('leaves the cache tag bus when its container is disposed', async () => {
    app = await appWith();
    await lookups();
    const tagBus = (await app.resolve(CacheService)).bus;
    const heard: Array<string | undefined> = [];
    (await app.container.resolve(TenantChangeBus)).subscribe((change) => heard.push(change.tenant));

    await app.dispose();
    app = undefined;
    await tagBus.publish(stampBumps([tenantChangeTag('acme')]));

    expect(heard).to.deep.eq([]);
  });

  it('is disposed while the cache does not answer, and does not listen when the cache answers later', async () => {
    LateCacheBus.gate = Promise.withResolvers<void>();
    app = await appWith({}, (container) => container.register(LateCacheBus).as(TenantChangeBus));
    const tagBus = (await app.resolve(CacheService)).bus;
    const heard: Array<string | undefined> = [];
    (await app.container.resolve(TenantChangeBus)).subscribe((change) => heard.push(change.tenant));

    await app.dispose();
    app = undefined;
    LateCacheBus.gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await tagBus.publish(stampBumps([tenantChangeTag('acme')]));

    expect(heard).to.deep.eq([]);
  });

  it('is a service of its container: a plain dispose(), as DI.dispose() makes it, stops the retry', async () => {
    FlakyCacheBus.failures = Number.MAX_SAFE_INTEGER;
    const container = DI.child();
    await container.resolve(FlakyCacheBus);
    await until(() => listenWarnings() >= 2);

    await container.dispose();
    const after = listenWarnings();
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(listenWarnings()).to.eq(after);
  });
});
