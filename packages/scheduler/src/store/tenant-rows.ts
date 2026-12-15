import { InvalidArgument } from '@spinajs/exceptions';
import { rowsAffected } from '@spinajs/orm';

import { RunAttemptModel } from '../models/RunAttemptModel.js';
import { RunLogModel } from '../models/RunLogModel.js';
import { RunModel } from '../models/RunModel.js';
import { RunStepModel } from '../models/RunStepModel.js';
import { ScheduleModel } from '../models/ScheduleModel.js';
import { deleteFrom } from './delete-from.js';
import { GLOBAL_TENANT } from './keys.js';

const PAGE = 500;

/**
 * Deletes the schedule instances of `tenant`, then its runs with their attempts, steps and journal; answers how many
 * instances and runs it removed. The instances go first, so no new run is queued for the tenant while its runs are
 * deleted; the children go before their run, so a retry after a crash finds the run again.
 */
export async function deleteScheduleTenantRows(tenant: string): Promise<number> {
  if (tenant === GLOBAL_TENANT) throw new InvalidArgument('scheduler: the rows of no tenant are not deleted by tenant', 'tenant');
  let removed = rowsAffected(await deleteFrom(ScheduleModel).where('Tenant', tenant));
  // spinajs-orm-ignore ORM102: deliberate paging, one pass per PAGE runs until none is left
  for (;;) {
    const ids = (await RunModel.query().select('Id').where('Tenant', tenant).orderBy('Id').take(PAGE)).map((run) => run.Id);
    if (ids.length === 0) break;
    await deleteFrom(RunAttemptModel).whereIn('RunId', ids);
    await deleteFrom(RunStepModel).whereIn('RunId', ids);
    await deleteFrom(RunLogModel).whereIn('RunId', ids);
    await RunModel.destroy(ids);
    removed += ids.length;
  }
  return removed;
}
