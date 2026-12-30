import sinon from 'sinon';
import { Cache, CacheCodec, CacheService, CacheStore, MemoryCacheStore, NamedCache } from '@spinajs/cache';
import { parseDuration } from '@spinajs/util';
import type { CacheLookup, CacheOptions, CacheReadOptions, CacheStoreRead, CacheStoreReadOptions, TagBump } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import type { Builder } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

// Broken implementations the suites must see fail (FX-1). A stub is undone by sinon.restore(); a store is used only
// where a test names it. A late bump waits for an explicit point of the run, never for a timer.

/**
 * M1: apply() returns at once and hands the bumps on later (BET8-C-F5): once the next cache lookup has answered
 * ('lookup'), or when the next statement reaches the sqlite driver ('statement': a runner that reads the database
 * before the cache after a write lets it land first).
 */
export function applyLater(until: 'lookup' | 'statement'): void {
  const held: Array<() => Promise<void>> = [];
  const release = async (): Promise<void> => {
    for (const send of held.splice(0)) await send();
  };
  const apply = sinon.stub(CacheService.prototype, 'apply');
  apply.callsFake(function (this: CacheService, bumps: readonly TagBump[]): Promise<void> {
    held.push(() => apply.wrappedMethod.call(this, bumps));
    return Promise.resolve();
  });
  if (until === 'lookup') {
    const lookup = sinon.stub(NamedCache.prototype, 'lookup');
    lookup.callsFake(async function (this: NamedCache, key: string, options: CacheOptions): Promise<CacheLookup<unknown>> {
      const found = await lookup.wrappedMethod.call(this, key, options);
      await release();
      return found;
    });
    return;
  }
  const execute = sinon.stub(SqliteOrmDriver.prototype, 'execute');
  execute.callsFake(async function (this: SqliteOrmDriver, builder: Builder<unknown>): Promise<unknown> {
    await release();
    return execute.wrappedMethod.call(this, builder);
  });
}

/** M1b: a store client that acknowledges a bump before the store applied it; the bump lands once the next read has answered (plan A K22 has nothing to wait for). */
@NewInstance()
@Injectable(CacheStore)
export class EarlyAckStore extends MemoryCacheStore {
  private readonly acknowledged: Array<readonly TagBump[]> = [];

  public override bump(bumps: readonly TagBump[]): Promise<void> {
    this.acknowledged.push(bumps);
    return Promise.resolve();
  }

  public override async get(key: string, _options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    const found = await super.get(key);
    for (const bumps of this.acknowledged.splice(0)) this.bumpNow(bumps);
    return found;
  }
}

/** M5: of the partition bumps of one write only the first is applied, so a write over two partitions invalidates one. */
export function firstPartitionOnly(): void {
  const stub = sinon.stub(CacheService.prototype, 'apply');
  stub.callsFake(function (this: CacheService, bumps: readonly TagBump[]): Promise<void> {
    const first = bumps.find((bump) => bump.tag.startsWith('part:'));
    return stub.wrappedMethod.call(this, bumps.filter((bump) => bump === first || !bump.tag.startsWith('part:')));
  });
}

/** Every cache a CacheService hands out is `mutant(cache)` until sinon.restore(); one mutant per cache. */
export function mutateCaches(mutant: (cache: Cache) => Cache): void {
  const mutants = new Map<Cache, Cache>();
  const stub = sinon.stub(CacheService.prototype, 'cache');
  stub.callsFake(function (this: CacheService, name?: string): Cache {
    const named = stub.wrappedMethod.call(this, name);
    let found = mutants.get(named);
    if (found === undefined) {
      found = mutant(named);
      mutants.set(named, found);
    }
    return found;
  });
}

abstract class ForwardingCache extends Cache {
  public readonly name: string;

  constructor(protected readonly inner: Cache) {
    super();
    this.name = inner.name;
  }

  public get<T>(key: string, options?: CacheReadOptions): Promise<T | undefined> {
    return this.inner.get<T>(key, options);
  }

  public set<T>(key: string, value: T, options: CacheOptions): Promise<void> {
    return this.inner.set(key, value, options);
  }

  public wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    return this.inner.wrap(key, options, compute);
  }

  public lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    return this.inner.lookup<T>(key, options);
  }

  public delete(key: string, options?: CacheReadOptions): Promise<void> {
    return this.inner.delete(key, options);
  }

  public invalidate(tags: readonly string[], options?: CacheReadOptions): Promise<void> {
    return this.inner.invalidate(tags, options);
  }
}

/** M2: a miss whose fill stores through set(), so it reads the versions, and starts the lifetime, when it stores (K2, K3 broken). */
export class FillAtFillTimeCache extends ForwardingCache {
  public override async lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    const found = await this.inner.lookup<T>(key, options);
    return found.hit ? found : { hit: false, fill: (value: T) => this.inner.set(key, value, options) };
  }
}

/** M3: single flight by key alone: a caller joins whatever computation of the key runs, begun before a bump or not (BET8-A-F1). */
export class KeyOnlyFlightCache extends ForwardingCache {
  private readonly codec = new CacheCodec();

  private readonly running = new Map<string, Promise<Uint8Array>>();

  public override async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    const joined = this.running.get(key);
    if (joined !== undefined) return this.codec.decode<T>(await joined);
    const done = this.inner.wrap(key, options, compute).then((value) => this.codec.encode(value));
    this.running.set(key, done);
    try {
      return this.codec.decode<T>(await done);
    } finally {
      this.running.delete(key);
    }
  }
}

/** M2w: a wrap that reads the tag versions, and starts the lifetime, when it stores: on a miss and in its stale refresh (M2's shape for wrap). */
export class StoreTimeWrapCache extends ForwardingCache {
  public override async wrap<T>(key: string, options: CacheOptions, compute: () => Promise<T>): Promise<T> {
    const found = await this.inner.lookup<T>(key, options);
    if (found.hit && found.stale) {
      void compute()
        .then((value) => this.inner.set(key, value, options))
        .catch(() => undefined);
    }
    if (found.hit) return found.value;
    const value = await compute();
    await this.inner.set(key, value, options);
    return value;
  }
}

/** M4s: a fill that cuts ttl to what is left of cache.maxTtl since its lookup, but leaves swr whole (K3's swr half). */
export class UncappedSwrFillCache extends ForwardingCache {
  constructor(
    inner: Cache,
    private readonly maxTtlMs: number,
  ) {
    super(inner);
  }

  public override async lookup<T>(key: string, options: CacheOptions): Promise<CacheLookup<T>> {
    const at = Date.now();
    const found = await this.inner.lookup<T>(key, options);
    if (found.hit) return found;
    const fill = (value: T): Promise<void> => {
      const left = this.maxTtlMs - (Date.now() - at);
      return this.inner.set(key, value, { ...options, ttl: Math.max(1, Math.min(parseDuration(options.ttl), left)) });
    };
    return { hit: false, fill };
  }
}
