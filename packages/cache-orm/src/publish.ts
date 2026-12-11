import { CacheService, TagBus, stampBumps } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';
import { CacheTagLogWriteFailed } from './errors.js';
import { cacheFailed } from './log.js';

/** A bus whose bumps of a write commit or roll back with the write's transaction and reach this process after its commit. */
export abstract class TransactionalTagBus extends TagBus {
  abstract publishIn(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void>;
}

/** Hands the tags of a write on `driver` to the cache after its transaction commits. Throws only CacheTagLogWriteFailed. */
export async function publishWriteTags(driver: OrmDriver, tags: readonly string[]): Promise<void> {
  if (tags.length === 0) return;
  try {
    const service = await DI.resolve(CacheService);
    const bus = service.bus;
    if (bus instanceof TransactionalTagBus) {
      const bumps = stampBumps(tags);
      await bus.publishIn(driver, bumps);
      // A bus hands a delivery to its subscribers without waiting for them. Applied here once more and awaited, in the
      // same commit queue, so the bumps are in this process's stores before the write, or its transaction(), returns.
      await driver.afterCommit(() => service.apply(bumps));
      return;
    }
    // Dropped by a rollback and by the rollback of a savepoint it was queued in; at once outside a transaction.
    await driver.afterCommit(() => service.invalidate(tags));
  } catch (error) {
    if (error instanceof CacheTagLogWriteFailed) throw error;
    cacheFailed(undefined, 'publish', error);
  }
}

/** `publishWriteTags` on the connection the tags belong to; with no Orm, an invalidation of this process's caches. */
export async function publishTags(driver: OrmDriver | undefined, tags: readonly string[]): Promise<void> {
  if (driver !== undefined) {
    await publishWriteTags(driver, tags);
    return;
  }
  await (await DI.resolve(CacheService)).invalidate(tags);
}
