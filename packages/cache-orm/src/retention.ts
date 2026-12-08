import { InvalidArgument } from '@spinajs/exceptions';
import { cacheOrmSettings } from './config.js';
import { logDrivers } from './connections.js';
import { CACHE_TAG_LOG_TABLE, hasTagLog } from './tag-log.js';

const HOUR_MS = 3_600_000;

function rowsAffected(result: unknown): number {
  const count: unknown = typeof result === 'object' && result !== null ? Reflect.get(result, 'RowsAffected') : undefined;
  return typeof count === 'number' ? count : 0;
}

/** Deletes the log rows created more than `retentionHours` before `now` on every log connection; returns how many. */
export async function pruneTagLog(retentionHours: number = cacheOrmSettings().tagLog.retentionHours, now: number = Date.now()): Promise<number> {
  if (!Number.isInteger(retentionHours) || retentionHours < 1) {
    throw new InvalidArgument(`pruneTagLog: retentionHours must be a whole number of hours, at least 1, got ${String(retentionHours)}`, 'retentionHours');
  }
  let deleted = 0;
  // spinajs-orm-ignore ORM102: one delete per connection that holds a log
  for (const driver of logDrivers()) {
    if (!(await hasTagLog(driver))) continue;
    const result: unknown = await driver.del().from(CACHE_TAG_LOG_TABLE).where('created_at', '<', now - retentionHours * HOUR_MS);
    deleted += rowsAffected(result);
  }
  return deleted;
}
