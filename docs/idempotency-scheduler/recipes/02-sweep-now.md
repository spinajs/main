# Sweep expired keys now and read what was deleted

Sometimes the clean-up cannot wait for the next occurrence: a load test filled `__idempotency`, a backup or a migration should not copy dead rows, or you want to see what a new `idempotency.sweepBatch` does. Start the `idempotency.sweep` schedule on demand, from code or a terminal, and read `{ swept, batches }` from its result. For work outside the scheduler, `sweepExpired()` runs the same loop under a signal of your choice.

## When to use

- An ops script or an admin action must clear expired keys before the next step.
- You check in staging that the sweep works, and how many rows one run deletes.
- A maintenance script should sweep for at most a fixed time and be recorded next to the scheduled runs.

## What you need

- Packages: `@spinajs/idempotency-scheduler`, `@spinajs/scheduler`
- The schedule registered: [Delete expired idempotency keys on a schedule](01-sweep-on-a-schedule.md)
- For `runNow`, a process running the scheduler loop. `runInline` and `scheduler:run --local` run in the calling process.

## Steps

1. Resolve `SchedulerService` and call `runNow()` with the schedule name, who asked, and how long to wait. The result of a finished run is the task's `IdempotencySweepResult`.
2. Handle the refusals: `RunConflict` when a sweep is already queued or running, `SchedulePaused` when the schedule is hard-paused.

```ts sample
import { DI } from '@spinajs/di';
import { RunConflict, SchedulePaused, SchedulerService } from '@spinajs/scheduler';
import type { TriggeredBy } from '@spinajs/scheduler';
import { IDEMPOTENCY_SWEEP_SCHEDULE } from '@spinajs/idempotency-scheduler';
import type { IdempotencySweepResult } from '@spinajs/idempotency-scheduler';

export type SweepAnswer =
  | { done: true; runId: string; result: IdempotencySweepResult }
  | { done: false; runId: string | null; reason: string };

export async function sweepIdempotencyKeysNow(by: TriggeredBy): Promise<SweepAnswer> {
  const scheduler = await DI.resolve(SchedulerService);
  try {
    const { runId, run } = await scheduler.runNow(IDEMPOTENCY_SWEEP_SCHEDULE, { triggeredBy: by, wait: { timeoutMs: 60_000 } });
    if (run?.status !== 'succeeded') {
      return { done: false, runId, reason: `run is ${run?.status ?? 'unknown'}` };
    }
    return { done: true, runId, result: run.result as IdempotencySweepResult };
  } catch (err) {
    if (err instanceof RunConflict) return { done: false, runId: err.runId, reason: 'a sweep is already in progress' };
    if (err instanceof SchedulePaused) return { done: false, runId: null, reason: `${err.schedule} is hard-paused` };
    throw err;
  }
}
```

3. Or start it from a terminal. `--wait` exits `0` only when the run succeeded; `--local` executes the run in the CLI process, so it works where no loop runs.

```bash
npx spinajs scheduler:run idempotency.sweep --wait
npx spinajs scheduler:run idempotency.sweep --local --json
```

## How it works

1. `runNow` inserts a `queued` run with trigger `manual` and your `triggeredBy`. Any replica's loop claims it and runs `IdempotencySweepTask`, as for a timed occurrence.
2. The task sweeps batch after batch until one deletes nothing. `{ timeoutMs }` limits only the waiting: when it passes, `run` shows the sweep still `running`, and the sweep goes on.
3. While a sweep is queued or running, `runNow` refuses with `RunConflict`. `force: true` skips that check, but two sweeps at once only split the same rows.

See [Start a run on demand with parameters](../../scheduler/recipes/03-run-on-demand.md) for `runNow`, its errors and their HTTP statuses and CLI exit codes.

## Variations

- **Sweep for a fixed time, recorded as a run.** `sweepExpired(service, signal)` is the loop of the task. Pass it a signal that also aborts on a timeout, and run it with `runInline`: it executes in this process, takes the schedule's lease (`ScheduleOverlap` when a sweep holds it) and is stored as a `manual` run of `idempotency.sweep`. The signal is checked between batches, so the batch in progress finishes.

```ts sample
import { DI } from '@spinajs/di';
import { IdempotencyService } from '@spinajs/idempotency';
import { ScheduleOverlap, SchedulerService } from '@spinajs/scheduler';
import { IDEMPOTENCY_SWEEP_SCHEDULE, sweepExpired } from '@spinajs/idempotency-scheduler';
import type { IdempotencySweepResult } from '@spinajs/idempotency-scheduler';

export async function sweepBeforeBackup(budgetMs: number): Promise<IdempotencySweepResult | 'busy'> {
  const scheduler = await DI.resolve(SchedulerService);
  const service = await DI.resolve(IdempotencyService);
  try {
    return await scheduler.runInline(
      IDEMPOTENCY_SWEEP_SCHEDULE,
      (ctx) => sweepExpired(service, AbortSignal.any([ctx.signal, AbortSignal.timeout(budgetMs)])),
      { triggeredBy: 'backup' },
    );
  } catch (err) {
    if (err instanceof ScheduleOverlap) return 'busy';
    throw err;
  }
}
```

- **Without the scheduler.** `sweepExpired(await DI.resolve(IdempotencyService), AbortSignal.timeout(60_000))` sweeps in the current process and records nothing. A single `IdempotencyService.sweep()` deletes one batch and answers how many rows it removed.
- **Over HTTP.** `POST /scheduler/schedules/idempotency.sweep/runs` of `@spinajs/scheduler-http`, with the `scheduler:run` permission. See [See its runs, trigger it, pause it](../README.md#see-its-runs-trigger-it-pause-it).

## Pitfalls

- **`runNow` with no loop running** leaves the run `queued`; with `wait` the call gives up after `timeoutMs`. Use `runInline` or `scheduler:run --local` in a process that does not run the loop.
- **A hard pause blocks manual runs; a plain pause does not.** After `scheduler:pause idempotency.sweep` you can still sweep by hand.
- **A big `swept` is not an error.** It means the interval or the reply `ttl`s let many keys expire between runs. Look at it next to the request rate before you shorten `sweepEvery`.
- **A sweep deletes only expired rows.** Running it now does not free a key whose reply is still kept, nor a claim whose lease still runs.

## See also

- [Delete expired idempotency keys on a schedule](01-sweep-on-a-schedule.md)
- [Start a run on demand with parameters](../../scheduler/recipes/03-run-on-demand.md)
- [Track work you run yourself as a run](../../scheduler/recipes/04-track-inline-work.md)
- [`@spinajs/idempotency` sweeping](../../idempotency/README.md#sweeping)
