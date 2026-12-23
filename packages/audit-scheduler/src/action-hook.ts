import { performance } from 'node:perf_hooks';
import { audit, auditStore, trailConfig } from '@spinajs/audit';
import type { AuditInput, AuditWriteOptions } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { SchedulerActionHook } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';

import { actionEvent, actionRules, outcomeOf, requestSnapshot } from './rules.js';
import type { AuditSchedulerConfig } from './rules.js';

/** Inside a tenant hook (-100), outside every hook of the default order: a refusal by an inner hook is recorded. */
export const SCHEDULER_AUDIT_HOOK_ORDER = -75;

const elapsed = (started: number): number => Math.round((performance.now() - started) * 100) / 100;

/** Records every operator action of the scheduler service listed in `audit.scheduler.actions` as an `action` event. */
@Injectable(SchedulerActionHook)
export class SchedulerAuditActionHook extends SchedulerActionHook {
  public override readonly order: number = SCHEDULER_AUDIT_HOOK_ORDER;

  @Config('audit.scheduler')
  protected Section!: AuditSchedulerConfig;

  private logger: Log | undefined;

  public async aroundAction(called: SchedulerActionInfo, next: () => Promise<SchedulerActionDetails>): Promise<SchedulerActionDetails> {
    const rules = actionRules(this.Section);
    if (!rules.actions.has(called.action)) return next();
    const info: SchedulerActionInfo = { ...called, request: requestSnapshot(called.request) };

    // Everything that can refuse an event is known before the action runs, so it fails here, not after the schedule changed.
    const trail = trailConfig(rules.trail);
    await auditStore(trail);
    const rejecting = trail.onFailure === 'reject';
    if (rejecting) await audit().record(actionEvent(info, 'attempt'), { trail: trail.name, mode: 'confirmed', onFailure: 'reject' });

    const after: AuditWriteOptions = rejecting ? { trail: trail.name, mode: 'confirmed', onFailure: 'continue' } : { trail: trail.name };
    const started = performance.now();
    let details: SchedulerActionDetails;
    try {
      details = await next();
    } catch (error) {
      await this.outcome(actionEvent(info, outcomeOf(error), { ms: elapsed(started), error }), after);
      throw error;
    }
    await this.outcome(actionEvent(info, 'ok', { details, ms: elapsed(started) }), after);
    return details;
  }

  protected log(): Pick<Log, 'error'> {
    return (this.logger ??= DI.resolve(Log, ['audit-scheduler']));
  }

  // The action already ran or failed: an event that cannot be written must not change what the caller is told.
  private async outcome(event: AuditInput, options: AuditWriteOptions): Promise<void> {
    try {
      await audit().record(event, options);
    } catch (error) {
      try {
        this.log().error({ error, action: event.action, outcome: event.outcome }, 'audit: the ${outcome} event of ${action} was not recorded');
      } catch {
        // A logger that fails must not fail the action either.
      }
    }
  }
}
