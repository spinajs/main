import { AuthzConfigError } from '@spinajs/authz';
import { cfg } from '@spinajs/configuration';
import { DateTime } from 'luxon';

import { recordDriver } from '../records.js';
import { HorizonRecord, LostRecord } from './horizon.js';
import { ChangeLogRecord } from './record.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `authz.changelog.retentionDays`. */
export function changeLogRetentionDays(): number {
  return cfg<number>('authz.changelog.retentionDays');
}

/**
 * Deletes the changes recorded more than `days` days before `now`, moves the horizon up to that cutoff and drops the
 * lost-write markers at or before it, in one
 * transaction: history deleted under an unmoved horizon would let a replay take a pruned key for an unchanged one.
 * Returns how many changes it deleted.
 */
export async function pruneChangeLog(days: number = changeLogRetentionDays(), now: Date = new Date()): Promise<number> {
  if (!Number.isInteger(days) || days < 1) throw new AuthzConfigError(`pruneChangeLog: retentionDays must be a positive integer, got ${String(days)}`);
  const cutoff = DateTime.fromJSDate(new Date(now.getTime() - days * DAY_MS));
  return recordDriver(ChangeLogRecord).transaction(async () => {
    const { RowsAffected } = await ChangeLogRecord.destroy().where('at', '<', cutoff);
    await HorizonRecord.update({ since: cutoff }).where('since', '<', cutoff);
    await LostRecord.destroy().where('at', '<=', cutoff);
    return RowsAffected;
  });
}
