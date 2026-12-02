import { Autoinject, DI, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { RunStatus, StructuredError } from '../contract.js';
import type { ScheduleDefinition } from '../interfaces.js';
import type { RunModel } from '../models/RunModel.js';
import { SchedulerSignals } from '../signals.js';
import { LeaseStore } from '../store/LeaseStore.js';
import { runScheduleKey } from '../store/keys.js';
import { ErrorTracker } from '../tracking/ErrorTracker.js';
import { HealthTracker } from '../tracking/HealthTracker.js';

export interface FinalizeInput {
  run: RunModel;
  def?: ScheduleDefinition;
  status: RunStatus;
  error: StructuredError | null;
  now: number;
  countsAsFailure: boolean;
  nextAttemptAt?: number | null;
}

/** The single hook every place that ends a run calls (executor, reaper, service, emit mirror). */
@Singleton()
@Injectable()
export class RunFinalizer {
  @Logger('SCHEDULER')
  protected Log: Log;

  @Autoinject(SchedulerSignals)
  protected Signals: SchedulerSignals;

  @Autoinject(ErrorTracker)
  protected Errors: ErrorTracker;

  @Autoinject(HealthTracker)
  protected Health: HealthTracker;

  public async finalized(input: FinalizeInput): Promise<void> {
    const { run, status, now } = input;

    // Every failed attempt counts in its error group, also one that will be retried. A shutdown is
    // routine (every deploy) and a cancel is a user's choice, so neither is grouped.
    const error = input.error;
    let regressed: string | null = null;
    if (error && run.Reason !== 'shutdown' && run.Reason !== 'cancelled') {
      await this.bestEffort(`record the error of run ${run.Id}`, async () => {
        const recorded = await this.Errors.record(run.Schedule, run.Id, error, now);
        if (recorded.regressed) regressed = recorded.fingerprint;
      });
    }
    // the run's own event goes out before the regression and the auto-pause it caused
    const signalRegression = async () => {
      if (error && regressed !== null) await this.Signals.errorRegressed(run, regressed, error);
    };

    if (status === 'retrying') {
      await this.Signals.retrying(run, input.nextAttemptAt ?? now, input.error);
      await signalRegression();
      return;
    }

    // A skipped/misfired record must not replace the run that is actually in progress.
    if (status !== 'skipped' && status !== 'misfired') {
      await DI.resolve(LeaseStore).recordLast(runScheduleKey(run), now, status, run.Id);
    }

    if (status === 'succeeded') {
      await this.bestEffort(`record the success of ${run.Schedule}`, async () => {
        await this.Health.recordSuccess(runScheduleKey(run), now);
        await this.Signals.healthChanged(run.Schedule, 0);
      });
    }
    let pausedAfter: number | null = null;
    if (status !== 'succeeded' && input.countsAsFailure) {
      await this.bestEffort(`record the failure of ${run.Schedule}`, async () => {
        const h = await this.Health.recordFailure(runScheduleKey(run), input.def?.pauseAfterFailures, now);
        await this.Signals.healthChanged(run.Schedule, h.consecutive);
        if (h.paused) pausedAfter = h.consecutive;
      });
    }

    await this.Signals.runFinished(run, {
      status,
      durationMs: run.StartedAt ? now - run.StartedAt : null,
      error: input.error,
      countsAsFailure: status !== 'succeeded' && input.countsAsFailure,
    });
    await signalRegression();
    if (pausedAfter !== null) await this.Signals.pausedByFailures(run.Schedule, pausedAfter, run.Tenant ?? null);
  }

  /** The run row is final already: a failed tracking write must not skip the rest of the hook. */
  protected async bestEffort(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.Log.warn(err as Error, `could not ${what}`);
    }
  }
}
