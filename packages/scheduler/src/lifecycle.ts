import { DI } from '@spinajs/di';
import type { Log } from '@spinajs/log-common';
import type { RunStatus, RunTrigger, StructuredError, TriggeredBy } from './contract.js';
import type { RunModel } from './models/RunModel.js';

/** A run as it was when the event was raised; frozen, so a listener cannot change the run. */
export interface ScheduleRunSnapshot {
  readonly runId: string;
  readonly schedule: string;
  /** The tenant of the schedule instance; null for the global instance. */
  readonly tenant: string | null;
  readonly trigger: RunTrigger;
  readonly triggeredBy: TriggeredBy | null;
  readonly attempt: number;
  readonly parentRunId: string | null;
  readonly scheduledAt: number | null;
  readonly startedAt: number | null;
  readonly reason: string | null;
}

export type SchedulerLifecycleEvent =
  | { readonly type: 'run.started'; readonly run: ScheduleRunSnapshot }
  | {
      readonly type: 'run.retrying';
      readonly run: ScheduleRunSnapshot;
      readonly nextAttemptAt: number;
      readonly error: StructuredError | null;
    }
  | {
      readonly type: 'run.finished';
      readonly run: ScheduleRunSnapshot;
      readonly status: RunStatus;
      readonly durationMs: number | null;
      readonly error: StructuredError | null;
      readonly countsAsFailure: boolean;
    }
  | {
      readonly type: 'schedule.paused';
      readonly schedule: string;
      readonly tenant: string | null;
      readonly consecutiveFailures: number;
    };

/**
 * Told when a run starts, is about to be retried and ends, and when a schedule is paused by its failures: every run,
 * whoever ended it (the executor, the reaper, a cancel, the emit mirror), skipped and misfired occurrences included.
 * Told after the fact and never awaited by the run: a listener cannot change a run's outcome, and one that throws is
 * logged. Runs in the async context of the code that ended the run, which is not the run's own. Every listener gets the
 * same frozen event; `error` is a frozen shallow copy, so `error.data` is shared with the queue events and other listeners.
 */
export abstract class SchedulerLifecycleListener {
  public abstract on(event: SchedulerLifecycleEvent): Promise<void>;
}

export function runSnapshot(run: RunModel): ScheduleRunSnapshot {
  return Object.freeze({
    runId: run.Id,
    schedule: run.Schedule,
    tenant: run.Tenant ?? null,
    trigger: run.Trigger,
    triggeredBy: run.TriggeredBy ? Object.freeze({ ...run.TriggeredBy }) : null,
    attempt: run.Attempt,
    parentRunId: run.ParentRunId ?? null,
    scheduledAt: run.ScheduledAt ?? null,
    startedAt: run.StartedAt ?? null,
    reason: run.Reason ?? null,
  });
}

/** Never rejects. Listeners are resolved on every event and told one after another, in registration order. */
export async function tellLifecycleListeners(event: SchedulerLifecycleEvent, log: Pick<Log, 'warn'>): Promise<void> {
  let listeners: SchedulerLifecycleListener[];
  try {
    listeners = (await DI.resolve(Array.ofType(SchedulerLifecycleListener))) ?? [];
  } catch (err) {
    log.warn(err as Error, `scheduler: the lifecycle listeners of a ${event.type} event could not be resolved`);
    return;
  }
  for (const listener of listeners) {
    try {
      await listener.on(event);
    } catch (err) {
      log.warn(err as Error, `scheduler: ${listener.constructor.name} failed on a ${event.type} event`);
    }
  }
}
