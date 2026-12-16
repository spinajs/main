import sinon from 'sinon';
import { CacheService, CacheStore, MemoryCacheStore, NamedCache } from '@spinajs/cache';
import type { CacheLookup, CacheOptions, CacheStoreRead, CacheStoreReadOptions, TagBump } from '@spinajs/cache';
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
