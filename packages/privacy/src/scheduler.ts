import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';

import { scheduledRetention } from './retention.js';
import type { RetentionResult } from './retention.js';

export const PRIVACY_RETENTION_SCHEDULE = 'privacy.retention';

/**
 * Blanks or deletes the expired personal data of the models that are not tenant models, daily on the leader; a
 * `scheduler.schedules` entry of the same name overrides the timing. Tenant models run in `@spinajs/privacy/tenancy/scheduler`.
 */
@Schedule(PRIVACY_RETENTION_SCHEDULE, { every: '24h', runOn: 'leader', overlap: 'skip', misfire: 'run-once' })
export class PrivacyRetentionTask extends ScheduledTask {
  public execute(ctx: Pick<RunContext, 'result'>): Promise<RetentionResult> {
    return scheduledRetention(ctx, 'global');
  }
}
