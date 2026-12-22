import type { AuditInput, AuditOutcome } from '@spinajs/audit';
import type { RunStatus, ScheduleRunSnapshot, SchedulerLifecycleEvent, StructuredError } from '@spinajs/scheduler';

import { scheduleSubject } from './rules.js';
import type { AuditSchedulerConfig } from './rules.js';

export type RunAuditEvent = 'started' | 'retrying' | 'finished' | 'paused';

const NAME_OF: Readonly<Record<SchedulerLifecycleEvent['type'], RunAuditEvent>> = { 'run.started': 'started', 'run.retrying': 'retrying', 'run.finished': 'finished', 'schedule.paused': 'paused' };
const NOT_FAILED: readonly RunStatus[] = ['succeeded', 'emitted'];

const matches = (patterns: readonly string[], name: string): boolean => patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name));

export interface RunRules {
  readonly trail: string;
  records(event: SchedulerLifecycleEvent): boolean;
}

export function runRules(section: AuditSchedulerConfig): RunRules {
  const { events, schedules, exclude, statuses } = section.runs;

  return {
    trail: section.trail,
    records(event: SchedulerLifecycleEvent): boolean {
      if (!events.includes(NAME_OF[event.type])) return false;
      const schedule = event.type === 'schedule.paused' ? event.schedule : event.run.schedule;
      if (!matches(schedules, schedule) || matches(exclude, schedule)) return false;
      return event.type !== 'run.finished' || statuses === undefined || statuses.includes(event.status);
    },
  };
}

const iso = (ms: number): string => new Date(ms).toISOString();

// The message is left out: it can quote the data the task worked on, and a trail may be kept for years.
const errorOf = (error: StructuredError | null): Record<string, unknown> => (error === null ? {} : { error: { name: error.name, ...(error.code === undefined ? {} : { code: error.code }), ...(error.step === undefined ? {} : { step: error.step }) } });

function runData(run: ScheduleRunSnapshot): Record<string, unknown> {
  return {
    runId: run.runId,
    tenant: run.tenant,
    trigger: run.trigger,
    attempt: run.attempt,
    ...(run.reason === null ? {} : { reason: run.reason }),
    ...(run.triggeredBy === null ? {} : { triggeredBy: { ...run.triggeredBy } }),
    ...(run.parentRunId === null ? {} : { parentRunId: run.parentRunId }),
    ...(run.scheduledAt === null ? {} : { scheduledAt: iso(run.scheduledAt) }),
    ...(run.startedAt === null ? {} : { startedAt: iso(run.startedAt) }),
  };
}

const runEvent = (name: RunAuditEvent, outcome: AuditOutcome, run: ScheduleRunSnapshot, more: Record<string, unknown>): AuditInput => {
  const subject = scheduleSubject(run.schedule);
  return { kind: 'action', action: `scheduler.run.${name}`, outcome, ...(subject ? { subject } : {}), data: { ...runData(run), ...more } };
};

export function lifecycleEvent(event: SchedulerLifecycleEvent): AuditInput {
  switch (event.type) {
    case 'run.started':
      return runEvent('started', 'attempt', event.run, {});
    case 'run.retrying':
      return runEvent('retrying', 'failed', event.run, { nextAttemptAt: iso(event.nextAttemptAt), ...errorOf(event.error) });
    case 'run.finished':
      return runEvent('finished', NOT_FAILED.includes(event.status) ? 'ok' : 'failed', event.run, { status: event.status, ...(event.durationMs === null ? {} : { durationMs: event.durationMs }), ...errorOf(event.error) });
    case 'schedule.paused': {
      const subject = scheduleSubject(event.schedule);
      return { kind: 'action', action: 'scheduler.schedule.paused', outcome: 'ok', ...(subject ? { subject } : {}), data: { tenant: event.tenant, reason: 'failures', consecutiveFailures: event.consecutiveFailures } };
    }
  }
}
