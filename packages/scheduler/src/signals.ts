import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { MetricMap } from '@spinajs/telemetry-common';
import type { RunStatus, StepStatus, StructuredError } from './contract.js';
import { ScheduleDead } from './events/ScheduleDead.js';
import { ScheduleErrorRegressed } from './events/ScheduleErrorRegressed.js';
import { SchedulePausedByFailures } from './events/SchedulePausedByFailures.js';
import { ScheduleRetrying } from './events/ScheduleRetrying.js';
import { ScheduleRunFailed } from './events/ScheduleRunFailed.js';
import { ScheduleRunStarted } from './events/ScheduleRunStarted.js';
import { ScheduleRunSucceeded } from './events/ScheduleRunSucceeded.js';
import { runSnapshot, tellLifecycleListeners } from './lifecycle.js';
import type { SchedulerLifecycleEvent } from './lifecycle.js';
import { schedulerCounter, schedulerGauge, schedulerHistogram, schedulerMetrics } from './metrics.js';
import type { RunModel } from './models/RunModel.js';
import { iso } from './run/events.js';
import { computeFingerprint } from './tracking/fingerprint.js';

export interface FinishedRunInfo {
  status: RunStatus;
  durationMs: number | null;
  error: StructuredError | null;
  /** The finalizer's health decision; `ScheduleRunFailed` follows it. */
  countsAsFailure: boolean;
}

/** An emit-mode run has one scheduler attempt; the queue's own attempt count is in the error data. */
function attemptsOf(run: RunModel, error: StructuredError | null): number {
  const queueAttempt = (error?.data as { attempt?: unknown } | undefined)?.attempt;
  return run.JobId && typeof queueAttempt === 'number' ? queueAttempt : run.Attempt;
}

/** The queue events send the original, possibly serialized later by a buffering transport. */
function frozenCopy(error: StructuredError | null): StructuredError | null {
  return error ? Object.freeze({ ...error }) : null;
}

/**
 * Run lifecycle notifications: log lines, `@spinajs/queue` events, metrics and the SchedulerLifecycleListener port.
 * Events are sent without waiting: a broker client may hold an emit while it is disconnected (the
 * STOMP transport buffers until it reconnects), and a run must neither lose its lease nor stay
 * active because of that.
 */
@Singleton()
@Injectable()
export class SchedulerSignals {
  @Logger('SCHEDULER')
  protected Log: Log;

  protected pending = new Set<Promise<void>>();
  /** Bounds the memory a long broker outage can hold when the transport buffers instead of failing. */
  protected maxPending = 10_000;
  protected dropped = 0;
  protected telling = new Set<Promise<void>>();
  protected untold = 0;
  /** Per schedule in this process: the causes that warned and the failed runs since the last success. */
  protected failing = new Map<string, { causes: Set<string>; failures: number }>();
  /** Past this many distinct causes in one failing streak, a new cause is logged like a repeat. */
  protected maxCauses = 32;

  /** Events not sent because `maxPending` sends were already in flight. */
  public get droppedEvents(): number {
    return this.dropped;
  }

  /** Lifecycle events not delivered because `maxPending` deliveries were already in flight. */
  public get droppedLifecycleEvents(): number {
    return this.untold;
  }

  public runStarted(run: RunModel, now: number): Promise<void> {
    this.Log.info(`run ${run.Id} of ${run.Schedule} started (attempt ${run.Attempt}, trigger ${run.Trigger})`);
    // a retry starts after its backoff by design, which is not lag
    const scheduledAt = run.ScheduledAt;
    if (run.Attempt === 1 && scheduledAt) {
      this.measure((m) =>
        schedulerGauge(m, 'lag_seconds').set({ name: run.Schedule }, Math.max(0, (now - scheduledAt) / 1000)),
      );
    }
    this.send(() =>
      ScheduleRunStarted.emit({
        Schedule: run.Schedule,
        RunId: run.Id,
        Trigger: run.Trigger,
        Attempt: run.Attempt,
        ScheduledAt: iso(run.ScheduledAt),
      }),
    );
    this.tell({ type: 'run.started', run: runSnapshot(run) });
    return Promise.resolve();
  }

  public runFinished(run: RunModel, info: FinishedRunInfo): Promise<void> {
    const text = `run ${run.Id} of ${run.Schedule} ended ${info.status}${
      info.durationMs !== null ? ` after ${info.durationMs} ms` : ''
    }`;
    const line = info.error ? `${text}: ${info.error.name}: ${info.error.message}` : text;
    if (info.countsAsFailure) this.failed(run.Schedule, info.error, line);
    else if (info.error) this.Log.warn(line);
    else this.Log.info(line);
    if (info.status === 'succeeded') this.recovered(run.Schedule);
    this.measure((m) => {
      schedulerCounter(m, 'runs_total').inc({ name: run.Schedule, status: info.status, trigger: run.Trigger });
      if (info.durationMs !== null) {
        schedulerHistogram(m, 'run_duration_seconds').observe({ name: run.Schedule }, info.durationMs / 1000);
      }
    });

    if (info.status === 'succeeded') {
      this.send(() =>
        ScheduleRunSucceeded.emit({
          Schedule: run.Schedule,
          RunId: run.Id,
          Attempt: run.Attempt,
          DurationMs: info.durationMs,
        }),
      );
    } else if (info.countsAsFailure) {
      this.send(() =>
        ScheduleRunFailed.emit({
          Schedule: run.Schedule,
          RunId: run.Id,
          Attempt: run.Attempt,
          Status: info.status,
          Error: info.error,
        }),
      );
      if (info.status === 'dead') {
        this.send(() =>
          ScheduleDead.emit({
            Schedule: run.Schedule,
            RunId: run.Id,
            Attempts: attemptsOf(run, info.error),
            Error: info.error,
          }),
        );
      }
    }
    this.tell({
      type: 'run.finished',
      run: runSnapshot(run),
      status: info.status,
      durationMs: info.durationMs,
      error: frozenCopy(info.error),
      countsAsFailure: info.countsAsFailure,
    });
    return Promise.resolve();
  }

  public retrying(run: RunModel, nextAttemptAt: number, error: StructuredError | null): Promise<void> {
    // the run has not failed yet; its final outcome is the line that warns
    this.Log.debug(
      `run ${run.Id} of ${run.Schedule} attempt ${run.Attempt} failed${
        error ? ` (${error.message})` : ''
      }; retrying at ${new Date(nextAttemptAt).toISOString()}`,
    );
    this.measure((m) => schedulerCounter(m, 'retries_total').inc({ name: run.Schedule }));
    this.send(() =>
      ScheduleRetrying.emit({
        Schedule: run.Schedule,
        RunId: run.Id,
        Attempt: run.Attempt,
        NextAttemptAt: new Date(nextAttemptAt).toISOString(),
        Error: error,
      }),
    );
    this.tell({ type: 'run.retrying', run: runSnapshot(run), nextAttemptAt, error: frozenCopy(error) });
    return Promise.resolve();
  }

  public stepFinished(run: RunModel, step: string, status: StepStatus, durationMs: number): Promise<void> {
    this.Log.trace(`run ${run.Id} step '${step}' ${status} in ${durationMs} ms`);
    this.measure((m) =>
      schedulerHistogram(m, 'step_duration_seconds').observe({ name: run.Schedule, step }, durationMs / 1000),
    );
    return Promise.resolve();
  }

  public errorRegressed(run: RunModel, fingerprint: string, error: StructuredError): Promise<void> {
    this.Log.warn(`error group ${fingerprint} of ${run.Schedule} regressed in run ${run.Id}: ${error.message}`);
    this.send(() =>
      ScheduleErrorRegressed.emit({ Schedule: run.Schedule, RunId: run.Id, Fingerprint: fingerprint, Error: error }),
    );
    return Promise.resolve();
  }

  public healthChanged(schedule: string, consecutiveFailures: number): Promise<void> {
    this.Log.trace(`schedule ${schedule}: ${consecutiveFailures} consecutive failure(s)`);
    this.measure((m) => schedulerGauge(m, 'consecutive_failures').set({ name: schedule }, consecutiveFailures));
    return Promise.resolve();
  }

  public pausedByFailures(schedule: string, consecutiveFailures: number, tenant: string | null = null): Promise<void> {
    this.Log.warn(`schedule ${schedule} paused after ${consecutiveFailures} consecutive failures`);
    // the first failure after the operator resumes it warns again; the count is kept for the recovery line
    this.failing.get(schedule)?.causes.clear();
    this.send(() => SchedulePausedByFailures.emit({ Schedule: schedule, ConsecutiveFailures: consecutiveFailures }));
    this.tell({ type: 'schedule.paused', schedule, tenant, consecutiveFailures });
    return Promise.resolve();
  }

  /** A cause is its error group's fingerprint; each warns once until the schedule succeeds again. */
  protected failed(schedule: string, error: StructuredError | null, line: string): void {
    let state = this.failing.get(schedule);
    if (!state) this.failing.set(schedule, (state = { causes: new Set(), failures: 0 }));
    state.failures++;
    if (!error) {
      this.Log.info(line);
      return;
    }
    const cause = computeFingerprint(schedule, error);
    if (state.causes.has(cause) || state.causes.size >= this.maxCauses) {
      this.Log.debug(line);
      return;
    }
    state.causes.add(cause);
    this.Log.warn(line);
  }

  protected recovered(schedule: string): void {
    const known = this.failing.get(schedule);
    if (!known) return;
    this.failing.delete(schedule);
    this.Log.info(`schedule ${schedule} succeeded again after ${known.failures} failure(s)`);
  }

  protected measure(record: (m: MetricMap) => void): void {
    const m = schedulerMetrics();
    if (!m) return;
    try {
      record(m);
    } catch (err) {
      this.Log.warn(err as Error, 'scheduler metric not recorded');
    }
  }

  /** Waits for the sends in flight, at most `timeoutMs` (real time); a hanging broker is left behind. */
  public async drain(timeoutMs = Infinity): Promise<void> {
    if (!this.pending.size && !this.telling.size) return;
    const all = Promise.all([...this.pending, ...this.telling]).then(() => undefined);
    if (timeoutMs === Infinity) return all;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });
    await Promise.race([all, limit]);
    clearTimeout(timer);
  }

  /** Best effort and never awaited by the run: a broker outage must not change a run's outcome. */
  protected send(emit: () => Promise<unknown>): void {
    if (this.pending.size >= this.maxPending) {
      if (this.dropped++ === 0) {
        this.Log.warn(`${this.maxPending} scheduler events are waiting for the broker; dropping new events`);
      }
      return;
    }
    const sending: Promise<void> = Promise.resolve()
      .then(emit)
      .then(
        () => undefined,
        (err) => this.Log.warn(err as Error, 'scheduler event not sent'),
      )
      .finally(() => this.pending.delete(sending));
    this.pending.add(sending);
  }

  /** Never awaited by the run, and kept apart from `pending`: a broker outage must not cost a listener its events. */
  protected tell(event: SchedulerLifecycleEvent): void {
    if (this.telling.size >= this.maxPending) {
      if (this.untold++ === 0) {
        this.Log.warn(
          `${this.maxPending} scheduler lifecycle events are waiting for their listeners; dropping new ones`,
        );
      }
      return;
    }
    const telling: Promise<void> = tellLifecycleListeners(Object.freeze(event), this.Log).finally(() =>
      this.telling.delete(telling),
    );
    this.telling.add(telling);
  }
}
