import { AuthzConfigError } from '@spinajs/authz';
import type { ResourceType } from '@spinajs/authz';
import { LockTimeout } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { tableOf } from '../ids.js';
import { locksRows } from './lock.js';
import { classesOf, typesAbove } from '../registry.js';
import { AUTHZ_RESOURCE_ANCESTOR_TABLE, AUTHZ_RESOURCE_LOCK_TABLE } from './table.js';

/** How long a rebuild waits for one lock, where the engine can limit that for one transaction. Package-internal; tests shorten it. */
export const REBUILD_LOCK_WAIT = { seconds: 5 };

/** `e` as the rebuild's own error when a lock timeout ended the type's transaction: at a table lock, or at a row lock of its DELETE. */
export function rebuildLockError(type: ResourceType, e: unknown): unknown {
  if (!(e instanceof LockTimeout)) return e;
  return new AuthzConfigError(`${type}: could not lock the tables of the rebuild in time: a transaction is writing them, or another rebuild is running; nothing of ${type} was changed; run the rebuild again when it has ended`, { cause: e });
}

/**
 * The first statements of a rebuild's transaction, before it reads: until it commits, no write of the tables the rebuild of
 * `type` reads and no write of authz_resource_ancestor runs; readers go on. The resource tables come first, because an
 * application's write takes its resource table before the observer writes the ancestor table: the other order deadlocks
 * with a move in flight. They come in name order, one order for every rebuild, so two rebuilds of different types never
 * lock the same tables in opposite orders (each table lock is held by one rebuild at a time).
 */
export async function lockForRebuild(driver: OrmDriver, type: ResourceType): Promise<void> {
  const tables = new Set([type, ...typesAbove(type)].flatMap((t) => classesOf(t).map(tableOf)));
  // A rebuild waiting in PostgreSQL's lock queue holds back every writer queued behind it, for as long as the transaction it waits for stays open.
  await driver.Transactions.limitLockWait(REBUILD_LOCK_WAIT.seconds);
  for (const table of [...tables].sort()) await driver.Transactions.lockTableShared(table);
  // Writers take their lock rows after their resource table and before the ancestor table: the same order here.
  if (locksRows(driver)) await driver.Transactions.lockTableShared(AUTHZ_RESOURCE_LOCK_TABLE);
  await driver.Transactions.lockTableShared(AUTHZ_RESOURCE_ANCESTOR_TABLE);
}
