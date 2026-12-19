// The tenancy subpath first, so the scope that tells tenant models apart is registered whenever this task is.
import './index.js';

import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';

import { scheduledRetention } from '../retention.js';
import type { RetentionResult } from '../retention.js';

export const PRIVACY_TENANT_RETENTION_SCHEDULE = 'privacy.retention.tenants';

/**
 * Blanks or deletes the expired personal data of the tenant models, daily on the leader, once inside each active tenant
 * (a tenant source such as `@spinajs/tenancy/scheduler` must be installed).
 */
@Schedule(PRIVACY_TENANT_RETENTION_SCHEDULE, { every: '24h', runOn: 'leader', overlap: 'skip', misfire: 'run-once', tenancy: 'each' })
export class PrivacyTenantRetentionTask extends ScheduledTask {
  public execute(ctx: Pick<RunContext, 'result'>): Promise<RetentionResult> {
    return scheduledRetention(ctx, 'tenant');
  }
}
