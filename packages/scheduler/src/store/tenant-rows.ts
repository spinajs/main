import { InvalidArgument } from '@spinajs/exceptions';
import { outer, rowsAffected } from '@spinajs/orm';

import { RunAttemptModel } from '../models/RunAttemptModel.js';
import { RunLogModel } from '../models/RunLogModel.js';
import { RunModel } from '../models/RunModel.js';
import { RunStepModel } from '../models/RunStepModel.js';
import { ScheduleModel } from '../models/ScheduleModel.js';
import { GLOBAL_TENANT } from './keys.js';

const PAGE = 500;

type RunChild = typeof RunAttemptModel | typeof RunStepModel | typeof RunLogModel;

/**
 * Deletes the schedule instances of `tenant`, then its runs with their attempts, steps and journal, then every attempt,
 * step and journal row whose run is gone; answers how many rows of the three kinds it removed. The instances go first,
 * so no new run is queued for the tenant while its runs are deleted; the children go before their run, so a retry after
 * a crash finds the run again.
 */
export async function deleteScheduleTenantRows(tenant: string): Promise<number> {
  if (tenant === GLOBAL_TENANT) throw new InvalidArgument('scheduler: the rows of no tenant are not deleted by tenant', 'tenant');
  let removed = rowsAffected(await ScheduleModel.destroy().where('Tenant', tenant));
  // spinajs-orm-ignore ORM102: deliberate paging, one pass per PAGE runs until none is left
  for (;;) {
    const ids = (await RunModel.query().select('Id').where('Tenant', tenant).orderBy('Id').take(PAGE).onPrimary()).map((run) => run.Id);
    if (ids.length === 0) break;
    await RunAttemptModel.destroy().whereIn('RunId', ids);
    await RunStepModel.destroy().whereIn('RunId', ids);
    await RunLogModel.destroy().whereIn('RunId', ids);
    const deleted = rowsAffected(await RunModel.destroy(ids));
    removed += deleted;
    // another deleter took this page first; the next call sees the rest
    if (deleted === 0) break;
  }
  // A run in flight keeps writing its children after its row is gone, and they carry no tenant: only their missing run
  // finds them, and counting them keeps the final pass of a deletion busy until the run stopped writing.
  for (const child of [RunAttemptModel, RunStepModel, RunLogModel]) removed += await deleteOrphans(child);
  return removed;
}

async function deleteOrphans(child: RunChild): Promise<number> {
  let removed = 0;
  // spinajs-orm-ignore ORM102: deliberate paging, one pass per PAGE child rows until none is left
  for (;;) {
    const rows = await child.query().select('RunId').whereNotExists(RunModel.query().whereColumn('Id', '=', outer('RunId'))).take(PAGE).onPrimary();
    const ids = [...new Set(rows.map((row) => row.RunId))];
    if (ids.length === 0) break;
    const deleted = rowsAffected(await child.destroy().whereIn('RunId', ids));
    removed += deleted;
    if (deleted === 0) break;
  }
  return removed;
}
