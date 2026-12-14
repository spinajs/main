# Keep a lease alive while long work runs

A claimed row is held only for `ttlMs`. Work that takes longer must renew the claim, write its progress, notice an operator's cancel, and stop at once when another replica has taken the row over. `Heartbeat` does all four on one timer.

## When to use

- One row's work can run longer than the lease (a large export, a slow remote API).
- Users or operators want to see progress and to cancel a running row.
- Losing the lease must stop the work instead of letting two replicas run the same row.

## What you need

- Packages: `@spinajs/durable`, `@spinajs/orm` and a driver
- The `export_jobs` table and the claim from [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md)

## Steps

1. Pick the timings. `leaseTtlMs` is the claim's TTL; renew every third of it (`renewEveryMs`), and tick more often (`intervalMs`) so progress is written soon after it changes.
2. Write `renew` as one fenced `UPDATE` that moves `ClaimedUntil` and stores the progress: every progress write renews the lease. Return `ok: false` when it matched no row, and read the cancel flag.
3. Turn `onLost` and `onCancel` into an `AbortSignal` the work listens to.
4. `stop()` the heartbeat in a `finally`, then make the final fenced write.

```ts sample
import { DI } from '@spinajs/di';
import { Clock, DbClock, Heartbeat, RowLease } from '@spinajs/durable';
import { Orm, type IUpdateResult } from '@spinajs/orm';

const LEASE_MS = 60_000;

export interface ClaimedJob {
  id: string;
  epoch: number;
  claimedAt: number;
}

export type ExportWork = (signal: AbortSignal, report: (done: number) => void) => Promise<void>;

export async function runExport(job: ClaimedJob, replicaId: string, work: ExportWork): Promise<'done' | 'lost' | 'cancelled'> {
  const driver = (await DI.resolve(Orm)).Connections.get('default')!;
  const lease = new RowLease(driver);
  const dbClock = DI.resolve(DbClock);
  const target = { table: 'export_jobs', key: { Id: job.id } };
  const fence = lease.fenced(target, replicaId, job.epoch);
  const stop = new AbortController();

  let progress = 0;
  let written = 0;

  const heartbeat = new Heartbeat({
    timers: DI.resolve(Clock),
    now: () => dbClock.now(),
    intervalMs: 5_000,
    renewEveryMs: LEASE_MS / 3,
    leaseTtlMs: LEASE_MS,
    leaseStartedAt: job.claimedAt,
    needsFlush: () => progress !== written,
    renew: async () => {
      const seen = progress;
      const r = (await driver
        .update()
        .in('export_jobs')
        .update({ ClaimedUntil: dbClock.now() + LEASE_MS, Progress: seen })
        .where(fence)) as IUpdateResult;
      if (r.RowsAffected !== 1) return { ok: false, cancelRequested: false };
      written = seen;
      const [row] = (await driver.select().from('export_jobs').columns(['CancelRequested']).where({ Id: job.id })) as Array<{ CancelRequested: unknown }>;
      return { ok: true, cancelRequested: !!row?.CancelRequested };
    },
    onLost: () => stop.abort('lost'),
    onCancel: () => stop.abort('cancelled'),
    onError: (err) => console.warn(`export ${job.id}: lease renewal failed, retrying on the next tick`, err),
  });

  heartbeat.start();
  try {
    await work(stop.signal, (done) => (progress = done));
  } catch (err) {
    if (!stop.signal.aborted) throw err;
  } finally {
    await heartbeat.stop(5_000);
  }

  if (stop.signal.reason === 'lost') return 'lost';
  const status = stop.signal.reason === 'cancelled' ? 'cancelled' : 'done';
  const r = (await driver
    .update()
    .in('export_jobs')
    .update({ Status: status, Progress: progress, ClaimedBy: null, ClaimedUntil: null })
    .where(fence)) as IUpdateResult;
  return r.RowsAffected === 1 ? status : 'lost';
}
```

The work function checks the signal between units and reports how far it got:

```ts
await runExport(job, REPLICA_ID, async (signal, report) => {
  for (let page = 1; page <= pages; page++) {
    signal.throwIfAborted();
    await writePage(page);
    report(page);
  }
});
```

## How it works

1. `start()` sets one interval of `intervalMs` on the `Clock` you pass as `timers`.
2. On each tick the heartbeat renews when `renewEveryMs` has passed since the last renewal, or earlier when `needsFlush()` says there is unwritten progress. It never queues a second renewal while one is still running.
3. A renewal that returns `ok: false` marks the lease lost: `onLost` runs once and the heartbeat stops renewing. `cancelRequested: true` calls `onCancel`.
4. A renewal that throws (the database is away) goes to `onError` and is tried again on the next tick. When no renewal has succeeded for `leaseTtlMs`, counted from `leaseStartedAt`, the lease is reported lost even if the last call still hangs: by then another replica may already have claimed the row.
5. `stop(maxWaitMs)` clears the timer and waits for a renewal in flight, but never past the moment the lease would expire nor longer than `maxWaitMs`, so a hung database cannot block shutdown.
6. `flush()` renews right away, after any renewal in flight, and rejects with that renewal's own error.

`now` and `leaseStartedAt` must be database time, the same time the claim used: here `DbClock.now()` and the `claimedAt` that the claim recorded. See [What it provides](../README.md#what-it-provides).

## Variations

- **No progress to write.** Return `{ ok: await lease.renew(target, replicaId, job.epoch, LEASE_MS, dbClock.now()), cancelRequested: false }` from `renew` and `() => false` from `needsFlush`.
- **Save progress before a risky step.** `await heartbeat.flush()` writes the progress and renews now, so a crash right after it loses nothing that was reported.
- **Cancel from an admin endpoint.** Set `CancelRequested = 1` on the row; the next renewal sees it and `onCancel` aborts the work. The workflow engine cancels instances the same way.

## Pitfalls

- **Ignoring the signal.** The heartbeat cannot stop your code. Work that never checks `signal` runs on after the lease is lost; only its fenced writes fail.
- **A renewal that is not fenced.** An `UPDATE` by key alone would extend another replica's claim. Always add `fenced(...)` to the `WHERE`.
- **`renewEveryMs` close to `leaseTtlMs`.** One slow or failed renewal then loses the lease. A third of the TTL leaves room for two failures.
- **Forgetting `stop()`.** The interval keeps the process alive and keeps renewing a row you no longer work on. Stop it in a `finally`.

## See also

- [Process each row on one replica with a fenced lease](01-claim-a-row-on-one-replica.md)
- [Test lease and retry timing with a fake clock](05-test-with-a-fake-clock.md)
- [Workflow operations](../../workflow/05-operations.md)
