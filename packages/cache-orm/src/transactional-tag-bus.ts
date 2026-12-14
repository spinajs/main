import { TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import type { OrmDriver } from '@spinajs/orm';

/**
 * A bus whose bumps of a write commit or roll back with the write's transaction and reach this process after its commit.
 * An implementation calls `recentBumps.record(bumps)` for every bump it delivers to this process, its own and those of
 * other processes: `recentBumps` does not subscribe to it.
 */
export abstract class TransactionalTagBus extends TagBus {
  abstract publishIn(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void>;
}
