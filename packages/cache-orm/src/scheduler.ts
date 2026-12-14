import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';
import { cacheOrmSettings } from './config.js';
import { pruneTagLog } from './retention.js';

export const TAG_LOG_RETENTION_SCHEDULE = 'cache.orm.tagLog.retention';

/** Prunes cache_tag_log hourly to cache.orm.tagLog.retentionHours; a scheduler.schedules entry of the same name overrides it. */
@Schedule(TAG_LOG_RETENTION_SCHEDULE, { every: '1h', runOn: 'leader', overlap: 'skip', misfire: 'run-once' })
export class TagLogRetentionTask extends ScheduledTask {
  public async execute(ctx: RunContext): Promise<{ readonly deleted: number; readonly retentionHours: number }> {
    const { retentionHours } = cacheOrmSettings().tagLog;
    const out = { deleted: await pruneTagLog(retentionHours), retentionHours };
    ctx.result(out);
    return out;
  }
}
