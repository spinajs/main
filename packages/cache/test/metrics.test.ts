import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Perf, PerfSink } from '@spinajs/log-common';
import type { IPerfMetric } from '@spinajs/log-common';
import { InProcessTransport, MessageTransport } from '@spinajs/message-bus';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheScope, CacheStore, MemoryCacheStore, cache } from '../src/index.js';
import type { CacheEntry, CacheReadOptions, CacheStoreRead } from '../src/index.js';

const seen: IPerfMetric[] = [];

class RecordingSink extends PerfSink {
  public collect(metric: IPerfMetric): void {
    seen.push(metric);
  }
}

@NewInstance()
@Injectable(CacheStore)
class DownStore extends MemoryCacheStore {
  public static bumps = 0;

  public override async get(): Promise<CacheStoreRead | undefined> {
    throw new Error('store down');
  }

  public override async set(): Promise<void> {
    throw new Error('store down');
  }

  public override async bump(tags: readonly string[]): Promise<void> {
    DownStore.bumps += 1;
    await super.bump(tags);
  }
}

@NewInstance()
@Injectable(CacheStore)
class GarbledStore extends MemoryCacheStore {
  public static deletes = 0;

  public override async set(key: string, entry: CacheEntry): Promise<void> {
    await super.set(key, { ...entry, value: new Uint8Array([1, 2, 3]) });
  }

  public override async delete(key: string): Promise<void> {
    GarbledStore.deletes += 1;
    await super.delete(key);
  }
}

@NewInstance()
@Injectable(CacheStore)
class OpenRefusingStore extends MemoryCacheStore {
  public override async configure(): Promise<void> {
    throw new Error('connection refused');
  }
}

class OffScope extends CacheScope {
  public static off = false;
  public segments(): readonly string[] | null {
    return OffScope.off ? null : [];
  }
}

class DeadTransport extends InProcessTransport {
  public override async send(): Promise<void> {
    throw new Error('wire down');
  }
}

const CONFIG = { cache: { ttlJitter: 0, breaker: { failures: 2, resetAfter: '1m' }, caches: { default: {}, down: { store: DownStore.name } } } };

const counters = (name: string): Array<Record<string, unknown>> => seen.filter((m) => m.name === name && m.kind === 'counter').map((m) => ({ ...m.labels, value: m.value }));

describe('cache metrics', () => {
  let app: TestApp;

  const boot = async (config: Record<string, unknown>, extra?: (container: IContainer) => void): Promise<void> => {
    app = await createTestApp({
      config,
      register: (container) => {
        container.register(RecordingSink).as(PerfSink);
        container.register(OffScope).as(CacheScope);
        extra?.(container);
      },
    });
    Perf.refreshSinks();
  };

  beforeEach(async () => {
    seen.length = 0;
    OffScope.off = false;
    await boot(CONFIG);
  });

  afterEach(async () => {
    await app.dispose();
    Perf.refreshSinks();
  });

  it('counts a miss, the computation, a store and a hit, labelled with the cache and the layer', async () => {
    await cache().wrap('k', { ttl: '1m', layer: 'orm' }, async () => 1);
    await cache().wrap('k', { ttl: '1m', layer: 'orm' }, async () => 1);
    const labels = { cache: 'default', layer: 'orm', value: 1 };
    expect(counters('cache.miss')).to.deep.eq([labels]);
    expect(counters('cache.store')).to.deep.eq([labels]);
    expect(counters('cache.hit')).to.deep.eq([labels]);
    expect(seen.filter((m) => m.name === 'cache.compute').map((m) => [m.kind, m.labels])).to.deep.eq([['span', { cache: 'default', layer: 'orm' }]]);
  });

  it('counts a stale read, a skip by scope, and an invalidation by its number of tags', async () => {
    const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    try {
      await cache().wrap('k', { ttl: '1m', swr: '1m' }, async () => 1);
      clock.tick(60_000);
      await cache().wrap('k', { ttl: '1m', swr: '1m' }, async () => 2);
    } finally {
      clock.restore();
    }
    OffScope.off = true;
    await cache().get('k');
    await cache().invalidate(['any:a', 'any:b']);
    expect(counters('cache.stale')).to.deep.eq([{ cache: 'default', layer: 'app', value: 1 }]);
    expect(counters('cache.skip')).to.deep.eq([{ cache: 'default', layer: 'app', reason: 'scope', value: 1 }]);
    expect(counters('cache.invalidate')).to.deep.eq([{ cache: 'default', layer: 'app', value: 2 }]);
  });

  it('counts every store failure, then skips the store once its breaker opens', async () => {
    for (let i = 0; i < 4; i += 1) await cache('down').get('k');
    const error = { cache: 'down', layer: 'app', op: 'get', value: 1 };
    const skip = { cache: 'down', layer: 'app', reason: 'breaker', value: 1 };
    expect(counters('cache.error')).to.deep.eq([error, error]);
    expect(counters('cache.skip')).to.deep.eq([skip, skip]);
  });

  // Fails when cache.store counts an attempted write instead of a written one.
  it('counts a write the store refused as an error, never as a stored entry', async () => {
    await cache('down').set('k', 1, { ttl: '1m' });
    expect(counters('cache.store')).to.deep.eq([]);
    expect(counters('cache.error')).to.deep.eq([{ cache: 'down', layer: 'app', op: 'set', value: 1 }]);
  });

  // Fails when a bump goes through the breaker: an open breaker would leave entries valid that must not be.
  it('still bumps a store whose breaker is open', async () => {
    for (let i = 0; i < 2; i += 1) await cache('down').get('k');
    DownStore.bumps = 0;
    await cache().invalidate(['any:t']);
    expect(DownStore.bumps).to.eq(1);
  });

  // Fails when a caller's string becomes a label: a cache name the configuration does not list, or a layer outside the three.
  it('labels only configured cache names and the three layers', async () => {
    OffScope.off = true;
    const odd: CacheReadOptions = JSON.parse('{ "layer": "tenant:acme" }');
    for (const name of ['report-of-acme/2026-12-03?user=42', 'constructor', '__proto__']) await cache(name).get('k');
    await cache().get('k', odd);
    const unconfigured = { cache: 'unconfigured', layer: 'app', reason: 'scope', value: 1 };
    expect(counters('cache.skip')).to.deep.eq([unconfigured, unconfigured, unconfigured, { cache: 'default', layer: 'app', reason: 'scope', value: 1 }]);
  });

  // Fails when an opening error escapes the call or is counted under another op.
  it('counts a store that fails to open as an error with op open, and still computes', async () => {
    await app.dispose();
    await boot({ cache: { ...CONFIG.cache, caches: { ...CONFIG.cache.caches, closed: { store: OpenRefusingStore.name } } } });
    expect(await cache('closed').wrap('k', { ttl: '1m' }, async () => 7)).to.eq(7);
    expect(counters('cache.error')).to.deep.include({ cache: 'closed', layer: 'app', op: 'open', value: 1 });
  });

  // Fails when bytes that cannot be decoded reach the caller as an error, are not counted, or stay in the store.
  it('reads bytes it cannot decode as a miss, counts them with op decode, and deletes the entry', async () => {
    await app.dispose();
    await boot({ cache: { ...CONFIG.cache, caches: { garbled: { store: GarbledStore.name } } } });
    GarbledStore.deletes = 0;
    await cache('garbled').set('k', 1, { ttl: '1m' });
    expect([await cache('garbled').get('k'), GarbledStore.deletes]).to.deep.eq([undefined, 1]);
    // The second read finds nothing, so it has nothing to count or delete.
    expect([await cache('garbled').get('k'), GarbledStore.deletes]).to.deep.eq([undefined, 1]);
    expect(counters('cache.error')).to.deep.eq([{ cache: 'garbled', layer: 'app', op: 'decode', value: 1 }]);
  });

  // Fails when the lower tier of a tiered cache counts its failures or skips under other names or labels.
  it('counts the lower tier of a tiered cache with tier lower', async () => {
    await app.dispose();
    await boot({ cache: { ...CONFIG.cache, caches: { ...CONFIG.cache.caches, tiered: { store: 'TieredCacheStore', lower: DownStore.name, consistency: 'strict' } } } });
    for (let i = 0; i < 3; i += 1) await cache('tiered').get('k');
    expect(counters('cache.error').filter((c) => c.tier === 'lower')).to.deep.eq([
      { cache: 'tiered', tier: 'lower', op: 'get', value: 1 },
      { cache: 'tiered', tier: 'lower', op: 'get', value: 1 },
    ]);
    expect(counters('cache.skip').filter((c) => c.tier === 'lower')).to.deep.eq([{ cache: 'tiered', tier: 'lower', reason: 'breaker', value: 1 }]);
  });

  it('counts a failed publish and keeps the local invalidation', async () => {
    await app.dispose();
    await boot(CONFIG, (container) => container.register(DeadTransport).as(MessageTransport));
    await cache().set('k', 1, { ttl: '1m', tags: ['any:t'] });
    await cache().invalidate(['any:t']);
    expect(await cache().get('k')).to.eq(undefined);
    expect([counters('cache.error'), counters('messageBus.publishFailed')]).to.deep.eq([[], [{ value: 1 }]]);
  });
});
