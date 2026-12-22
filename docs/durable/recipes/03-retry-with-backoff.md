# Retry a failed row later with backoff

A row whose work failed should come back after a delay that grows with each attempt, on any replica, even after every replica restarted. `computeBackoff` gives the delay, `isRetryable` and `NonRetryableError` decide whether to try again, and the next attempt's time is stored on the row in database time.

## When to use

- Your own work table holds jobs that call systems that fail now and then.
- A retry must survive a restart, so an in-memory `setTimeout` is not enough.
- Some errors (bad input, a 4xx answer) must fail the row at once.

The scheduler, the workflow engine and the outbox relay already retry this way; see [Retry a failed job and resume where it stopped](../../scheduler/recipes/02-retry-and-resume.md) and [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md) before you build your own.

## What you need

- Packages: `@spinajs/durable`, `@spinajs/orm` and a driver
- The `export_jobs` table and the claim from [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md); this recipe uses its `Attempt`, `DueAt` and `LastError` columns

## Steps

1. Write the policy as `RetryPolicyOptions` and turn it into a `NormalizedRetry` with `parseDuration` of `@spinajs/util`. `@spinajs/durable` exports no normalizer of its own, so the defaults below are this sample's choice.
2. On failure, ask `isRetryable()`. When the row has attempts left, store `DueAt = now + computeBackoff(retry, attempt)` and set it `pending` again; otherwise mark it `failed`. Do it in one fenced `UPDATE` that also releases the claim.

```ts sample
import { DI } from '@spinajs/di';
import { computeBackoff, DbClock, isRetryable, NonRetryableError, RowLease, type NormalizedRetry, type RetryPolicyOptions } from '@spinajs/durable';
import { parseDuration } from '@spinajs/util';
import { Orm, type IUpdateResult } from '@spinajs/orm';

export class ExportRejected extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ExportRejected';
  }
}

export function normalizeRetry(o: RetryPolicyOptions): NormalizedRetry {
  return {
    attempts: o.attempts,
    backoff: o.backoff ?? 'exponential',
    delayMs: parseDuration(o.delay ?? '10s', 'retry.delay'),
    maxDelayMs: parseDuration(o.maxDelay ?? '30m', 'retry.maxDelay'),
    retryOn: o.retryOn,
  };
}

export const EXPORT_RETRY = normalizeRetry({
  attempts: 5,
  backoff: 'exponential',
  delay: '30s',
  maxDelay: '15m',
  // a 4xx answer will not change on the next attempt
  retryOn: (err) => !(err instanceof ExportRejected && err.status < 500),
});

export interface ClaimedJob {
  id: string;
  epoch: number;
  attempt: number;
}

export async function recordFailure(job: ClaimedJob, replicaId: string, error: unknown): Promise<'retrying' | 'failed' | 'lost'> {
  const driver = (await DI.resolve(Orm)).Connections.get('default')!;
  const lease = new RowLease(driver);
  const target = { table: 'export_jobs', key: { Id: job.id } };
  const now = DI.resolve(DbClock).now();

  const attempt = job.attempt + 1;
  const retry = attempt < EXPORT_RETRY.attempts && isRetryable(EXPORT_RETRY, error);
  const patch = retry ? { Status: 'pending', DueAt: now + computeBackoff(EXPORT_RETRY, attempt) } : { Status: 'failed' };

  const r = (await driver
    .update()
    .in('export_jobs')
    .update({ ...patch, Attempt: attempt, LastError: error instanceof Error ? error.message : String(error), ClaimedBy: null, ClaimedUntil: null })
    .where(lease.fenced(target, replicaId, job.epoch))) as IUpdateResult;

  if (r.RowsAffected !== 1) return 'lost';
  return retry ? 'retrying' : 'failed';
}

export function rejectEmptyExport(rows: number): void {
  if (rows === 0) throw new NonRetryableError('the export selected no rows');
}
```

3. In the worker, read `Attempt` together with the claim and call `recordFailure()` from the `catch` around the work. The claim query of recipe 01 already selects only rows whose `DueAt` has passed, so a retried row waits for its delay on every replica.

## How it works

1. `attempts` is the total number of attempts, the first one included. `Attempt` on the row counts the finished ones, so the row above gets attempts 1 to 5.
2. `computeBackoff(retry, attempt)` returns `delayMs` for `'fixed'`. For `'exponential'` it returns `delayMs × 2^(attempt-1)`, capped at `maxDelayMs`, with ±10 % jitter and the result capped again. With `30s` and `15m` that is about 30 s, 1 min, 2 min and 4 min.
3. `isRetryable(retry, err)` is `false` for a `NonRetryableError`, whatever `retryOn` says. Without `retryOn` every other error is retryable; a `retryOn` that throws counts as `false`.
4. `parseDuration` accepts `500ms`, `10s`, `5m`, `2h`, `30d`, `1w` or a number of milliseconds, and throws `InvalidArgument` naming the field for anything else.
5. `DueAt` is database time (`DbClock.now()`), so the delay holds whichever replica picks the row up next, and a restart only delays the row until a replica polls again.

See [What it provides](../README.md#what-it-provides).

## Variations

- **Retry inside one call, in memory.** For a short remote call, wait between attempts with the `Clock` from DI. `Clock.sleep(ms, signal)` resolves early when the signal aborts, so shutdown is not held up:

  ```ts
  for (let attempt = 1; ; attempt++) {
    try {
      return await callPartnerApi(signal);
    } catch (err) {
      if (attempt >= EXPORT_RETRY.attempts || !isRetryable(EXPORT_RETRY, err) || signal.aborted) throw err;
      await DI.resolve(Clock).sleep(computeBackoff(EXPORT_RETRY, attempt), signal);
    }
  }
  ```

- **Wrap the cause.** `new NonRetryableError('partner rejected the file', err)` keeps the original error in `inner`.
- **Deterministic delays in tests.** `computeBackoff(retry, attempt, () => 0.5)` has no jitter: the random term `random() * 2 - 1` is `0`.

## Pitfalls

- **`attempts` is not "retries".** `attempts: 1` means no retry at all.
- **`retryOn` cannot rescue a `NonRetryableError`.** `isRetryable` returns `false` for it without calling `retryOn`.
- **Local time in `DueAt`.** A replica whose clock runs behind would pick the row up early. Use `DbClock`.
- **An unfenced failure write** can overwrite the result of the replica that took the row over. Keep `fenced(...)` in the `WHERE` and check the count.

## See also

- [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md)
- [Skip finished steps when a row runs again](04-resume-from-a-journal.md)
- [Workflow steps and replay](../../workflow/01-steps-and-replay.md)
