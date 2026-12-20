import type { ResourceRef } from '@spinajs/authz';
import { SqlExpressions, supportsRowLocks } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { groupIds } from './group-ids.js';
import { AUTHZ_RESOURCE_LOCK_TABLE } from './table.js';

const byType = (a: [string, string[]], b: [string, string[]]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/** Row locks exist on PostgreSQL and MySQL; MSSQL has no clause in the builder, and SQLite's one writer needs none. */
export function locksRows(driver: OrmDriver): boolean {
  return supportsRowLocks(driver) && driver.Container.resolve(SqlExpressions).rowLock('update') !== '';
}

/** One insert-or-ignore; a row another transaction inserted and has not committed makes it wait for that transaction. */
export async function ensureLockRows(driver: OrmDriver, refs: readonly ResourceRef[]): Promise<void> {
  if (!locksRows(driver)) return;
  const rows = [...groupIds(refs)].sort(byType).flatMap(([type, ids]) => [...ids].sort().map((id) => ({ resource_type: type, resource_id: id })));
  if (rows.length > 0) await driver.insert().into(AUTHZ_RESOURCE_LOCK_TABLE).values(rows).orIgnore();
}

/** Locks the lock rows of `refs` in (type, id) order until the write's transaction ends. */
export async function lockRows(driver: OrmDriver, refs: readonly ResourceRef[], mode: 'update' | 'share'): Promise<void> {
  if (!locksRows(driver)) return;
  // spinajs-orm-ignore ORM102: one locking select per resource type
  for (const [type, ids] of [...groupIds(refs)].sort(byType)) {
    const select = driver.select().from(AUTHZ_RESOURCE_LOCK_TABLE).columns(['resource_id']).where('resource_type', type).whereIn('resource_id', [...ids].sort()).orderBy('resource_id');
    if (mode === 'update') select.forUpdate();
    else select.forShare();
    await select;
  }
}
