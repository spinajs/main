# Retry a failed job and resume where it stopped

A job that talks to other systems fails now and then. Give its schedule a `retry` policy and the scheduler retries the run with backoff. Make it `resumable` and a retry skips the steps that already completed, gets their stored results back, and continues from the last checkpoint instead of starting over.

## When to use

- A job calls a remote API, a file server or another database that is sometimes down.
- A job has expensive phases (download, transform, store) and a failure in the last one should not repeat the first ones.
- Some errors are permanent (bad input, a 4xx answer) and must not be retried at all.

## What you need

- Packages: `@spinajs/scheduler`
- A running scheduler loop: [Run a recurring job once across replicas](01-run-a-recurring-job.md)

## Steps

1. Split the work into named steps. A completed step's return value is stored (as JSON, up to `maxStepResultBytes`, default 64 KiB) and is what a resumed retry gets back instead of running the step again.
2. Set `retry` on the schedule: `attempts` is the total number of attempts, the first one included. Use `retryOn` to say which errors are worth another attempt, and throw `NonRetryableError` to fail at once.
3. Set `resumable: true` and save progress inside a long step with `ctx.checkpoint()`; a retry reads it back from `ctx.lastCheckpoint`.
4. Set `timeout` so a hung attempt is aborted instead of holding the schedule forever.

```ts sample
import { NonRetryableError, RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

interface Rate {
  code: string;
  rate: number;
}

class FeedError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'FeedError';
  }
}

class RatesFeed {
  public async today(signal: AbortSignal): Promise<Rate[]> {
    if (signal.aborted) throw new FeedError(503, 'request aborted');
    return [
      { code: 'EUR', rate: 4.31 },
      { code: 'USD', rate: 3.97 },
    ];
  }
}

async function storeBatch(batch: Rate[]): Promise<void> {
  console.log(`stored ${batch.length} rates`);
}

const BATCH = 500;

@Schedule('import-rates', {
  cron: '0 6 * * *',
  retry: {
    attempts: 4,
    backoff: 'exponential',
    delay: '1m',
    maxDelay: '15m',
    // A 4xx answer will not change on the next attempt.
    retryOn: (err) => !(err instanceof FeedError && err.status < 500),
  },
  resumable: true,
  timeout: '30m',
})
export class ImportRates extends ScheduledTask {
  protected feed = new RatesFeed();

  public async execute(ctx: RunContext) {
    ctx.expectSteps(3);

    const rates = await ctx.step('download', () => this.feed.today(ctx.signal));

    await ctx.step('validate', () => {
      const invalid = rates.filter((r) => !(r.rate > 0));
      if (invalid.length > 0) {
        throw new NonRetryableError(`${invalid.length} rate(s) are not positive: ${invalid.map((r) => r.code).join(', ')}`);
      }
    });

    await ctx.step('store', async (s) => {
      const saved = ctx.lastCheckpoint as { stored?: number } | null;
      for (let i = saved?.stored ?? 0; i < rates.length; i += BATCH) {
        await storeBatch(rates.slice(i, i + BATCH));
        await ctx.checkpoint({ stored: Math.min(i + BATCH, rates.length) });
        s.progress({ done: Math.min(i + BATCH, rates.length), total: rates.length });
      }
    });

    ctx.log.info('rates imported', { count: rates.length });
    return { imported: rates.length };
  }
}
```

## How it works

```mermaid
stateDiagram-v2
    [*] --> running
    running --> succeeded
    running --> retrying: error, attempts left
    retrying --> running: after the backoff delay
    running --> dead: error, no attempts left
    running --> failed: error not retryable
    running --> aborted: cancel, or a timeout not retried
```

1. An attempt that throws is checked against the policy. `NonRetryableError` and errors `retryOn` rejects end the run `failed`. Otherwise, while attempts remain, the run goes `retrying` with a `NextAttemptAt`. When the last attempt fails, it ends `dead`.
2. The delay is `delay` for `backoff: 'fixed'`, and `delay × 2^(attempt-1)` with ±10 % jitter, capped by `maxDelay`, for `'exponential'`. Here: about 1, 2 and 4 minutes.
3. Any replica may claim the due retry. With `resumable: true` it builds a resume map from the completed steps of the previous attempt: `ctx.step('download', …)` returns the stored rates without calling the feed, `validate` is skipped too, and `store` runs again with the last checkpoint in `ctx.lastCheckpoint`.
4. A `timeout` aborts the attempt with reason `timeout`; it is retried like an error (and `retryOn` is asked). A replica shutdown or an expired lease is always retried while attempts remain, without asking `retryOn`.

Each attempt has its own row; `scheduler:run:show <id>` lists the attempts, the steps of each and the error. See [Retries and resume](../../../packages/scheduler/README.md#retries-and-resume) and [Inside a run: `RunContext`](../../../packages/scheduler/README.md#inside-a-run-runcontext).

## Variations

- **Retry by hand from a chosen step.** After a `failed` or `dead` run, start a linked retry that resumes from a step and gets the full automatic budget again:

  ```bash
  npx spinajs scheduler:retry <run id> --from-step store
  npx spinajs scheduler:retry --schedule import-rates --failed-since 2026-12-01T00:00:00Z
  ```

  The same from code: `service.retry(runId, { triggeredBy, fromStep: 'store' })` and `service.retryFailed('import-rates', since, { triggeredBy })` on `SchedulerService`. See [Inspect, cancel, retry and pause runs](05-operate-runs.md).
- **A step whose result should not be stored.** `ctx.step('render', fn, { persistResult: false })` runs again on resume. Use it for large or non-JSON values.
- **Weighted progress.** `ctx.step('store', fn, { weight: 5 })` makes that step count five times as much in the run's overall progress; `ctx.expectSteps(7)` tells the roll-up the total weight in advance.
- **Stop retrying a schedule that keeps failing.** `pauseAfterFailures: 5` pauses it after five failed runs in a row. See [Get alerted when a schedule keeps failing](07-alert-on-failures.md).
- **Retry policy from configuration.** A `scheduler.schedules` entry can set `retry` (without `retryOn`, which is code only), for example `{ name: 'import-rates', retry: { attempts: 6, delay: '5m' } }`.

## Pitfalls

- **Side effects before the checkpoint repeat.** A step that failed half way runs again from its start on resume. Save a checkpoint after each unit of work and make that unit idempotent.
- **A step result that cannot be stored** (not JSON, or over `maxStepResultBytes`) is not resumed: the step runs again. A step that returned `undefined` resumes as `null`.
- **A non-resumable retry starts without the checkpoint.** `ctx.lastCheckpoint` is only carried over with `resumable: true`.
- **Steps run one at a time.** A `ctx.step()` inside another step, or two started with `Promise.all`, throws. Run the parallel work inside one step.
- **Cancel never retries.** `scheduler:cancel` ends the run `aborted` / `cancelled`, whatever the policy.
- **No automatic retries** for `runOn: 'all'` schedules, emit-mode schedules (the queue retries the job) and `runInline` calls (the caller gets the error).
- **Two retries of one run both run.** Two concurrent manual retries, or two `runNow` calls, can each create a run; the schedule lease keeps them from overlapping, but the work runs twice.

## See also

- [Retries and resume](../../../packages/scheduler/README.md#retries-and-resume)
- [Schedule options](../../../packages/scheduler/docs/configuration.md#schedule-options)
- [Run a recurring job once across replicas](01-run-a-recurring-job.md)
- [Inspect, cancel, retry and pause runs](05-operate-runs.md)
