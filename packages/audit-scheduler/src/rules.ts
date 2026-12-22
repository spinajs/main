import { createHash } from 'node:crypto';
import { AUDIT_WIDTHS } from '@spinajs/audit';
import type { AuditInput, AuditOutcome, AuditSubject } from '@spinajs/audit';
import { AuthenticationFailed, Forbidden } from '@spinajs/exceptions';
import type { RunStatus, SchedulerAction, SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';

import type { RunAuditEvent } from './run-rules.js';

// Local: @spinajs/audit does not export its guard, and this package uses public exports only.
export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** `audit.scheduler`, with the schema defaults filled in. */
export interface AuditSchedulerConfig {
  readonly trail: string;
  readonly actions: readonly SchedulerAction[];
  readonly runs: {
    readonly events: readonly RunAuditEvent[];
    readonly schedules: readonly string[];
    readonly exclude: readonly string[];
    /** Unset: every status. */
    readonly statuses?: readonly RunStatus[];
  };
}

export interface ActionRules {
  readonly trail: string;
  readonly actions: ReadonlySet<SchedulerAction>;
}

export const actionRules = (section: AuditSchedulerConfig): ActionRules => ({ trail: section.trail, actions: new Set(section.actions) });

/** The schedule as an event's subject; the digest of a name wider than the subject column. */
export function scheduleSubject(schedule: unknown): AuditSubject | undefined {
  if (typeof schedule !== 'string' || schedule === '') return undefined;
  return { type: 'schedule', id: schedule.length > AUDIT_WIDTHS.subject_id ? createHash('sha256').update(schedule).digest('hex') : schedule };
}

/**
 * A JSON copy of the request, taken when the action is asked: `params` is the caller's own object, and a deferred
 * event is serialized later. A bigint becomes its digits, as the audit core writes it. A request JSON cannot copy is
 * returned as it is, for the audit service to judge.
 */
export function requestSnapshot(request: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  try {
    const copy: unknown = JSON.parse(JSON.stringify(request, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)));
    return isRecord(copy) ? copy : request;
  } catch {
    return request;
  }
}

export const outcomeOf = (error: unknown): AuditOutcome => (error instanceof Forbidden || error instanceof AuthenticationFailed ? 'denied' : 'failed');

export const errorName = (error: unknown): string => {
  if (!(error instanceof Error)) return typeof error;
  return error.name !== 'Error' ? error.name : error.constructor.name;
};

export interface ActionSettled {
  readonly details?: SchedulerActionDetails;
  readonly ms?: number;
  readonly error?: unknown;
}

export function actionEvent(info: SchedulerActionInfo, outcome: AuditOutcome, settled: ActionSettled = {}): AuditInput {
  const subject = scheduleSubject(info.request.schedule ?? settled.details?.schedule);
  return {
    kind: 'action',
    action: `scheduler.action.${info.action}`,
    outcome,
    ...(subject ? { subject } : {}),
    data: {
      triggeredBy: info.triggeredBy,
      request: info.request,
      ...(settled.details === undefined ? {} : { result: settled.details }),
      ...(settled.ms === undefined ? {} : { ms: settled.ms }),
      ...(settled.error === undefined ? {} : { error: errorName(settled.error) }),
    },
  };
}
