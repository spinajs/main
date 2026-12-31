import { CACHE_METRICS, CacheService, stampBumps } from '@spinajs/cache';
import { Injectable, LazyInject, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import type { OrmDriver } from '@spinajs/orm';
import { CacheTagLogWriteFailed } from './errors.js';
import { TransactionalTagBus } from './transactional-tag-bus.js';

/** Hands the tags of a write to the cache and its bus after the write's transaction commits. */
@Singleton()
@Injectable()
export class WriteTagPublisher {
  @LazyInject(CacheService)
  protected Cache: CacheService | Promise<CacheService>;

  @Logger('cache')
  protected Log: Log;

  /** With no driver, for an application without an Orm, it invalidates at once. For a write it throws only CacheTagLogWriteFailed. */
  public async publish(driver: OrmDriver | undefined, tags: readonly string[]): Promise<void> {
    if (tags.length === 0) return;
    if (driver === undefined) {
      await (await this.Cache).invalidate(tags);
      return;
    }
    try {
      await this.publishWrite(driver, tags);
    } catch (error) {
      if (error instanceof CacheTagLogWriteFailed) throw error;
      this.failed(error);
    }
  }

  /** Counts and logs an invalidation that could not be worked out or sent; the write stands. */
  public failed(error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' });
    try {
      this.Log.warn({ op: 'publish', error }, 'cache-orm: publish failed; entries that read the written rows may stay until their TTL');
    } catch {
      // A logger that cannot write must not fail the write.
    }
  }

  private async publishWrite(driver: OrmDriver, tags: readonly string[]): Promise<void> {
    // The cache of the Orm that made the write: the ORM resolves its middlewares, and so this service, from the root.
    const service = await driver.Container.resolve(CacheService);
    const bus = service.bus;
    if (bus instanceof TransactionalTagBus) {
      const bumps = stampBumps(tags);
      await bus.publishIn(driver, bumps);
      // A bus hands a delivery to its subscribers without waiting for them. Applied here once more and awaited, in the
      // same commit queue, so the bumps are in this process's stores before the write, or its transaction(), returns.
      await driver.Transactions.afterCommit(() => service.apply(bumps));
      return;
    }
    // Dropped by a rollback and by the rollback of a savepoint it was queued in; at once outside a transaction.
    await driver.Transactions.afterCommit(() => service.invalidate(tags));
  }
}
