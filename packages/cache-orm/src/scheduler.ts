import { Config } from '@spinajs/configuration';
import { Autoinject } from '@spinajs/di';
import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';
import { CacheTagLog } from './tag-log.js';

export const TAG_LOG_RETENTION_SCHEDULE = 'cache.orm.tagLog.retention';

/** Prunes cache_tag_log hourly to cache.orm.tagLog.retentionHours; a scheduler.schedules entry of the same name overrides it. */
@Schedule(TAG_LOG_RETENTION_SCHEDULE, { every: '1h', runOn: 'leader', overlap: 'skip', misfire: 'run-once' })
export class TagLogRetentionTask extends ScheduledTask {
  @Autoinject(CacheTagLog)
  protected TagLog: CacheTagLog;

  @Config('cache.orm.tagLog.retentionHours')
  protected RetentionHours: number;

  public async execute(ctx: RunContext): Promise<{ readonly deleted: number; readonly retentionHours: number }> {
    const out = { deleted: await this.TagLog.prune(), retentionHours: this.RetentionHours };
    ctx.result(out);
    return out;
  }
}
