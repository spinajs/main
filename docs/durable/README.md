# `@spinajs/durable`

Building blocks for work that must survive a crash and run on several replicas: a clock you can replace, database time, retry backoff, a lease on a table row, a heartbeat that keeps the lease, replay of recorded steps, and named fault points for tests. The scheduler, workflows, the queue outbox and idempotency are built on them. The package has no tables, no configuration keys and starts no timers of its own.

Use it when you write a work table of your own. For a job, use [`@spinajs/queue`](../queue/README.md); for a cron schedule, [`@spinajs/scheduler`](../scheduler/README.md); for a process of several steps, [`@spinajs/workflow`](../workflow/README.md). Durations such as `'30s'` are parsed by `parseDuration()` of [`@spinajs/util`](../util/README.md).

## Recipes

Step-by-step guides for work tables of your own, from fenced leases and heartbeats to retries, step replay, fake time and fault injection: [durable recipes](recipes/README.md).

## Install

```sh
npm install @spinajs/durable
```

## What it provides

| Export | What it does |
| --- | --- |
| `Clock`, `DurableSystemClock` | Time and timers behind DI. `DurableSystemClock` is the registered default and uses the host's timers. |
| `DbTimeSource`, `SqlDbTimeSource`, `DbClock` | `DbClock.sync()` reads the database time once and keeps the offset; `now()` is local time plus that offset. `SqlDbTimeSource` reads the `default` connection's time with `driver.clock().epochMillis()`, so it works on every SQL driver (SQLite, PGlite, PostgreSQL, MySQL, MSSQL). |
| `computeBackoff`, `isRetryable`, `NonRetryableError`, `RetryPolicyOptions`, `NormalizedRetry` | When to try again, and whether to ([Retry](#retry)). |
| `Heartbeat`, `HeartbeatOptions` | One timer that renews a lease and flushes progress, and reports the lease lost after `leaseTtlMs` without a successful renewal ([Heartbeat](#heartbeat)). |
| `buildReplayMap`, `JournalRecord` | Recorded results by key from a journal, optionally cut from a key on ([Replay](#replay)). |
| `RowLease`, `RowLeaseTarget`, `RowLeaseColumns` | A lease on one table row, fenced by an epoch ([RowLease](#rowlease)). |
| `defaultSqlDriver(owner?)` | The ORM driver of the connection `default`. Throws `InvalidOperation` that starts with `owner` when there is none. For a package that keeps its table next to the application's data. |
| `FaultInjector`, `NoFaults`, `FaultPointName` | Named points where production code lets the simulation harness inject a fault. `NoFaults` is the registered default and does nothing. |

The `@spinajs/durable/testing` subpath ships `FakeClock` (on `@sinonjs/fake-timers`, without touching the global timers) and `FakeDbTimeSource`, which reports the fake time plus `clock.dbSkewMs`.

```ts sample
import { DI } from '@spinajs/di';
import { Clock, DbClock, DbTimeSource } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';

export async function skewedDbClock(): Promise<number> {
  const clock = new FakeClock('2026-01-05T10:00:00Z');
  clock.dbSkewMs = 45_000;
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);

  const dbClock = DI.resolve(DbClock);
  await dbClock.sync();
  await clock.advance(1000);
  return dbClock.now() - clock.now(); // 45000
}
```

## Clock

Take time and timers from an injected `Clock` instead of `Date.now()` and `setTimeout()`, and a test can move time by hand.

| Member | Meaning |
| --- | --- |
| `now()` | Epoch milliseconds of this host |
| `setTimeout(fn, ms)`, `clearTimeout(handle)` | A one-time timer. The handle is a `TimerHandle`: keep it, do not look inside |
| `setInterval(fn, ms)`, `clearInterval(handle)` | A repeating timer |
| `sleep(ms, signal?)` | Resolves after `ms`, or at once when `signal` aborts. It never rejects, so check `signal.aborted` afterwards |

Replicas compare lease times with each other, so those times must come from one clock: the database. `DbClock` is a singleton that holds the difference between the database clock and `Clock`:

| Member | Meaning |
| --- | --- |
| `sync()` | Reads the database time, stores the difference and returns that time |
| `now()` | Local time plus the stored difference. No query. Before the first `sync()` it is plain local time |
| `offset` | The stored difference in milliseconds |

Call `sync()` at the start of each pass over your table. `now()` is then cheap enough for every row.

`SqlDbTimeSource` reads the ORM connection named `default`, so the application sets `db.DefaultConnection`. To read another database, register your own `DbTimeSource`:

```ts sample
import { DI } from '@spinajs/di';
import { DbTimeSource } from '@spinajs/durable';
import { Orm } from '@spinajs/orm';

export class JobsDbTimeSource extends DbTimeSource {
  public async read(): Promise<number> {
    const driver = (await DI.resolve(Orm)).Connections.get('jobs')!;
    return driver.clock().epochMillis();
  }
}

// before anything resolves DbClock
DI.register(JobsDbTimeSource).as(DbTimeSource);
```

This changes the time source of every package in the process that uses `DbClock`.

## Retry

`RetryPolicyOptions` is what a caller writes: `attempts` (the first one included), `backoff`, `delay`, `maxDelay`, `retryOn`. `NormalizedRetry` is the same with the durations in milliseconds; the [retry recipe](recipes/03-retry-with-backoff.md) shows the conversion.

- `computeBackoff(retry, attempt, random?)` returns the wait after failed attempt number `attempt` (the first is `1`). `'exponential'` doubles `delayMs` each time, adds up to 10 % jitter either way and never exceeds `maxDelayMs`. `'fixed'` always returns `delayMs`: no jitter and no cap.
- `isRetryable(retry, error)` is `false` for a `NonRetryableError`, whatever `retryOn` says. Otherwise it asks `retryOn(error)`; without one the answer is `true`. A `retryOn` that throws counts as `false`.
- Neither counts attempts. Compare the attempt number with `retry.attempts` yourself.

Throw `NonRetryableError(message, inner?)`, or a subclass, for a failure that will not go away: invalid input, a deleted record. Queue jobs, workflow steps and scheduled tasks stop retrying on it.

## Heartbeat

`Heartbeat` keeps a lease alive while long work runs. It has one timer, and each beat calls your `renew()`, which writes the lease and the progress in one statement.

| `HeartbeatOptions` | Meaning |
| --- | --- |
| `timers` | The `Clock` that runs the timer |
| `now` | Current time, from `DbClock.now()` |
| `intervalMs` | Timer period. Progress is written at most this often |
| `renewEveryMs` | Renew this often even without progress. Use a third of `leaseTtlMs` |
| `leaseTtlMs` | How long the lease holds without a renewal |
| `leaseStartedAt?` | When the lease was taken. Pass the `now` of your claim. Default: when the object is built |
| `needsFlush()` | `true` when there is progress to write |
| `renew()` | Writes the lease. Returns `{ ok, cancelRequested }`; `ok: false` means another owner has it |
| `onLost()` | The lease is gone. Called once. Stop the work and write nothing more |
| `onCancel()` | `renew()` answered `cancelRequested: true`. Called on each such beat |
| `onError?(error)` | `renew()` threw. The next tick tries again |

`start()` starts the timer. `flush()` renews now and rejects when that renewal throws. `stop(maxWaitMs?)` ends the timer and waits for a renewal in progress, but never past the end of the lease.

The lease also counts as lost when renewals fail or hang for `leaseTtlMs`, because another replica may take the row by then. The [heartbeat recipe](recipes/02-keep-a-lease-alive.md) has a full example.

## Replay

`buildReplayMap(records, fromKey?)` turns the journal of earlier attempts into a map from step key to result. A step whose key is in the map does not run again.

- Only `succeeded` and `skipped` records count; the latest attempt wins.
- A record with `resultStored: false` is left out, so that step runs again.
- With `fromKey`, that step and every step after it, in the latest attempt that reached it, are left out: "run again from here".

A `JournalRecord` has `key`, `status`, `result`, `resultStored`, `attempt` and `seq` (the order inside one attempt). Keys must be the same on every run, so do not build them from random values or the current time. See [Resume from a journal](recipes/04-resume-from-a-journal.md).

## `RowLease`

A row is claimable when its owner column is `NULL` or its expiry is in the past. `claim()` reads the current epoch on the primary, then runs, through `claimObserved()`, one compare-and-set `UPDATE` conditioned on that epoch; `renew()` and `release()` are one conditional `UPDATE` each. The affected-row count says whether this owner won.

- `claim(target, owner, ttlMs, now, extraWhere?)` takes a free row, sets the owner and `now + ttlMs`, increments the epoch and returns the new epoch, or `null` when the row is held or missing. `extraWhere` adds equality conditions (`null` means `IS NULL`).
- `claimObserved(target, owner, ttlMs, now, observed, extraWhere?)` is `claim` for a caller that already read the row's epoch (a batch scan): it skips the read and loses when the epoch has moved.
- `renew(target, owner, epoch, ttlMs, now)` extends the expiry while this owner still holds this epoch.
- `release(target, owner, epoch)` clears the owner and the expiry and keeps the epoch.
- `fenced(target, owner, epoch)` returns the equality conditions (key, owner, epoch) for a write that must commit only while this owner holds this epoch. After another owner's claim such a write affects 0 rows.

`target` is a `RowLeaseTarget`: `{ table, key }`, where `key` holds the primary key columns and their values. `renew()` still works after the expiry, as long as nobody else claimed the row.

The default columns are `ClaimedBy`, `ClaimedUntil` and `ClaimEpoch`; pass a `RowLeaseColumns` (`{ owner, until, epoch }`) as the second constructor argument to use others. The epoch column must be `NOT NULL` with a default of `0`. Pass `now` from `DbClock`, never from the replica's own clock. On MySQL the connection must report found rows (mysql2's default): otherwise a renewal that writes identical values reads as a lost lease.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { DbClock, RowLease } from '@spinajs/durable';

export async function finishJob(id: string, replicaId: string): Promise<boolean> {
  const driver = (await DI.resolve(Orm)).Connections.get('default')!;
  const lease = new RowLease(driver);
  const target = { table: 'jobs', key: { Id: id } };
  const now = await DI.resolve(DbClock).sync();

  const claim = await lease.claim(target, replicaId, 60_000, now, { Status: 'due' });
  if (!claim) return false;
  await driver.update().in('jobs').update({ Status: 'done' }).where(lease.fenced(target, replicaId, claim.epoch));
  return lease.release(target, replicaId, claim.epoch);
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Clock | `Clock`; singleton | `DurableSystemClock` | `FakeClock` (tests) | `DI.register(() => myClock).as(Clock)` before anything that uses it is resolved |
| Database time source | `DbTimeSource`; singleton | `SqlDbTimeSource` | `FakeDbTimeSource` (tests) | `DI.register(MySource).as(DbTimeSource)` before `DbClock` is resolved |
| Database clock | `DbClock`; singleton | itself | none | Replace its source instead |
| Fault injector | `FaultInjector`; singleton | `NoFaults` | none shipped | Tests only: `DI.register(MyFaults).as(FaultInjector)` ([recipe](recipes/06-inject-faults.md)) |

`RowLease` and `Heartbeat` are plain classes: build them with `new`.

## Fault points

`FaultPointName` lists every point: `outbox.after-insert`, `outbox.after-publish`, `outbox.before-mark`, `workflow.after-step-fn`, `workflow.before-journal`, `workflow.after-journal`, `workflow.lease-renew`, `scheduler.lease-renew`, `queue.before-ack` and `idempotency.after-claim`. Production code calls `await faults.point(name, detail)`; only a test harness registers an implementation other than `NoFaults`.

## The scheduler

`@spinajs/scheduler` re-exports the clock, retry and heartbeat symbols, `FakeClock` and `FakeDbTimeSource` included, so a scheduler app does not need this package as a dependency. `DurableSystemClock` is named `SchedulerSystemClock` there. `RowLease`, `buildReplayMap()`, `defaultSqlDriver()` and the fault points come only from here.

## Used by

- [`@spinajs/scheduler`](../scheduler/README.md): run leases, retries and the database clock.
- [`@spinajs/workflow`](../workflow/README.md): instance leases, step retries, the replay map and fault points.
- [`@spinajs/idempotency`](../idempotency/README.md): claim leases and the database clock.
- [`@spinajs/queue`](../queue/10-outbox.md): the outbox's database clock, row claims, relay backoff and fault points; `NonRetryableError` in jobs.
- [`@spinajs/http-socket`](../http-socket/README.md): database time for the leases in its shared store.
- [`@spinajs/tenancy-orm`](../tenancy-orm/README.md): the lease on a tenant's lifecycle operation.
- [`@spinajs/simulation`](../simulation/README.md): a fake clock and the fault points, to test the packages above.
