# `@spinajs/durable`

Building blocks for work that must survive a crash and run on several replicas: a clock you can replace, database time, retry backoff, a lease on a table row, a heartbeat that keeps the lease, replay of recorded steps, and fault points for tests.

## Install

```sh
npm install @spinajs/durable
```

## Features

| Feature | What it does |
| --- | --- |
| [Clock](#clock) | Take time and timers from a service, so a test can move time by hand |
| [Database time](#database-time) | Compare lease times on one clock that all replicas share: the database |
| [Background loops](#background-loops) | Run a timer's callback outside the request and the transaction that started the timer |
| [Retry](#retry) | Compute the wait after a failed attempt, and tell which errors to retry |
| [Heartbeat](#heartbeat) | Renew a lease and save progress while long work runs; hear when the lease is lost |
| [Replay](#replay) | Skip the steps an earlier attempt finished; you store the journal |
| [`RowLease`](#rowlease) | Let one replica at a time own a table row; needs three columns in your table |
| [Testing with a fake clock](#testing-with-a-fake-clock) | Move time by hand in a test, and let the database clock run ahead or behind |
| [Fault points](#fault-points) | Write an injector that crashes the outbox or a workflow at a named point, for tests |
| [Recipes](recipes/README.md) | Step-by-step guides, from fenced leases and heartbeats to retries and fake time |

## Quick start

Claim a row, write the result only while you still hold it, and release it. The `jobs` table needs the columns `ClaimedBy`, `ClaimedUntil` and `ClaimEpoch` ([`RowLease`](#rowlease)), and the application sets `db.DefaultConnection`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { DbClock, PROCESS_REPLICA_ID, RowLease } from '@spinajs/durable';

export async function finishJob(id: string, replicaId = PROCESS_REPLICA_ID): Promise<boolean> {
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

## Not in this package

It has no tables and no configuration keys, and it starts no timer by itself. Use it for a work table of your own. For a job, use [`@spinajs/queue`](../queue/README.md); for a cron schedule, [`@spinajs/scheduler`](../scheduler/README.md); for a process of several steps, [`@spinajs/workflow`](../workflow/README.md).

## Clock

Take time and timers from an injected `Clock` instead of `Date.now()` and `setTimeout()`, and a test can move time by hand. `DurableSystemClock` is the registered default and uses the timers of the host.

| Member | Meaning |
| --- | --- |
| `now()` | Epoch milliseconds of this host |
| `setTimeout(fn, ms)`, `clearTimeout(handle)` | A one-time timer. The handle is a `TimerHandle`: keep it, do not look inside |
| `setInterval(fn, ms)`, `clearInterval(handle)` | A repeating timer |
| `sleep(ms, signal?)` | Resolves after `ms`, or at once when `signal` aborts. It never rejects, so check `signal.aborted` afterwards |
| `settleWithin(work, ms)` | Waits until the promise `work` settles, but at most `ms`. For a shutdown that must not hang. It never rejects and does not say which came first; `work` itself goes on |

`DurableSystemClock` cannot wait longer than 2^31 - 1 ms, about 24.8 days: a longer `setTimeout()` or `sleep()` ends after that time. So a schedule run with a longer `timeout` is timed out after 24.8 days. The `timeout` of a workflow may be longer: the engine counts what is left of it each time the instance wakes up, and only an instance that works for 24.8 days without a pause is timed out too early.

## Database time

Replicas compare lease times with each other, so those times must come from one clock: the database. `DbClock` is a singleton that holds the difference between the database clock and `Clock`:

| Member | Meaning |
| --- | --- |
| `sync()` | Reads the database time, stores the difference and returns that time |
| `now()` | Local time plus the stored difference. No query. Before the first `sync()` it is plain local time |
| `fresh(onRefreshError)` | `now()` for code without a loop. The first call in a process waits for a read and rejects when it fails; the next call then reads again. Once the last read is a minute old, a call starts another one in the background and answers from the stored difference |
| `offset` | The stored difference in milliseconds |

Call `sync()` at the start of each pass over your table. `now()` is then cheap enough for every row.

`now()` can be behind the database by the time the answer took to come back. A replica that cannot renew may therefore work on for that time, and up to one heartbeat interval more, after another one took its lease.

A service that writes a time now and then, and has no such pass, calls `fresh()`. The background read runs outside the caller's context, because a failed read inside the caller's transaction would abort that transaction on PostgreSQL. Its error goes to `onRefreshError`, so log it there; the stored difference stays in use, and a call after another minute tries again.

`SqlDbTimeSource` is the registered default. It reads the ORM connection named `default` with `driver.clock().epochMillis()`, on SQLite, PGlite, PostgreSQL, MySQL and MSSQL, so the application sets `db.DefaultConnection`. To read another database, register your own `DbTimeSource`:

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

This changes the time source of every package in the process that uses `DbClock`: the scheduler, workflows, idempotency, the queue outbox, `@spinajs/http-socket` with `OrmIdempotencyStore`, and the tenant lifecycle of `@spinajs/tenancy-orm`.

## Background loops

A timer or a promise nobody awaits keeps the async context of the code that started it: its request store, trace and transaction. A service that starts a loop is often resolved for the first time inside a request, so wrap the callback in `inRootContext(fn)`. It runs `fn` outside all of them and returns its result:

```ts sample
import { inRootContext, type Clock, type TimerHandle } from '@spinajs/durable';

export const startLoop = (clock: Clock, pass: () => void): TimerHandle => clock.setInterval(() => inRootContext(pass), 60_000);
```

Wrap the callback, not the call that sets the timer: a `FakeClock` runs the callback in the context of the code that advances it. The outbox and the job retention of `@spinajs/queue`, the `WorkflowWorker` of `@spinajs/workflow` and the loop of `@spinajs/scheduler` run outside the caller's context in the same way.

## Retry

`RetryPolicyOptions` is what a caller writes: `attempts` (the first one included), `backoff`, `delay`, `maxDelay`, `retryOn`. `NormalizedRetry` is the same with every value filled in and the durations in milliseconds. The [retry recipe](recipes/03-retry-with-backoff.md) has a full example.

- `normalizeRetry(options, defaults, where)` turns the first into the second. `defaults` is a `RetryDefaults`: `{ backoff, delayMs, maxDelayMs }`. A `delay` longer than `defaults.maxDelayMs` raises that cap; a `maxDelay` the caller wrote stays. It throws an `InvalidArgument` that starts with `where` for `attempts` below 1 or not an integer, for a `backoff` other than `'fixed'` and `'exponential'`, and for a duration it cannot read.
- `computeBackoff(retry, attempt, random?)` returns the wait after failed attempt number `attempt` (the first is `1`). `'exponential'` doubles `delayMs` each time, adds up to 10 % jitter either way and never exceeds `maxDelayMs`. `'fixed'` always returns `delayMs`: no jitter and no cap.
- `isRetryable(retry, error)` is `false` for a `NonRetryableError`, whatever `retryOn` says. Otherwise it asks `retryOn(error)`; without one the answer is `true`. A `retryOn` that throws counts as `false`.
- None of them counts attempts. Compare the attempt number with `retry.attempts` yourself.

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
- `free(now)` returns the condition "no owner, or the expiry is in the past" for a `where()`, so a scan finds the same rows that `claimObserved()` accepts.
- `renew(target, owner, epoch, ttlMs, now)` extends the expiry while this owner still holds this epoch.
- `release(target, owner, epoch)` clears the owner and the expiry and keeps the epoch.
- `fenced(target, owner, epoch)` returns the equality conditions (key, owner, epoch) for a write that must commit only while this owner holds this epoch. After another owner's claim such a write affects 0 rows.

`owner` is a name of your own for the replica, or `PROCESS_REPLICA_ID`: host name (cut to 40 characters), process id and a random part, the same for the whole process and at most 64 characters. The scheduler, the workflow engine and the outbox relay use it when they get no `replicaId`.

`target` is a `RowLeaseTarget`: `{ table, key }`, where `key` holds the primary key columns and their values. `renew()` still works after the expiry, as long as nobody else claimed the row.

The default columns are `ClaimedBy`, `ClaimedUntil` and `ClaimEpoch`; pass a `RowLeaseColumns` (`{ owner, until, epoch }`) as the second constructor argument to use others. The epoch column must be `NOT NULL` with a default of `0`. Pass `now` from `DbClock`, never from the replica's own clock. On MySQL the connection must report found rows (mysql2's default): otherwise a renewal that writes identical values reads as a lost lease.

`defaultSqlDriver(owner?)` returns the ORM driver of the connection `default`, for a package that keeps its table next to the application's data. Without that connection it throws an `InvalidOperation` whose message starts with `owner`.

The [Quick start](#quick-start) shows a claim, a fenced write and a release.

## Testing with a fake clock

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

## Fault points

`FaultPointName` lists every point: `outbox.after-insert`, `outbox.after-publish`, `outbox.before-mark`, `workflow.after-step-fn`, `workflow.before-journal`, `workflow.after-journal`, `workflow.lease-renew`, `scheduler.lease-renew`, `queue.before-ack` and `idempotency.after-claim`. Production code calls `await faults.point(name, detail)`; only a test harness registers a `FaultInjector` other than the default `NoFaults`, which does nothing.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Clock | `Clock`; singleton | `DurableSystemClock` | `FakeClock` (tests) | `DI.register(() => myClock).as(Clock)` before anything that uses it is resolved |
| Database time source | `DbTimeSource`; singleton | `SqlDbTimeSource` | `FakeDbTimeSource` (tests) | `DI.register(MySource).as(DbTimeSource)` before `DbClock` is resolved |
| Database clock | `DbClock`; singleton | itself | none | Replace its source instead |
| Fault injector | `FaultInjector`; singleton | `NoFaults` | none shipped | Tests only: `DI.register(MyFaults).as(FaultInjector)` ([recipe](recipes/06-inject-faults.md)) |

`RowLease` and `Heartbeat` are plain classes: build them with `new`.

## The scheduler

`@spinajs/scheduler` re-exports the clock, retry and heartbeat symbols, `FakeClock` and `FakeDbTimeSource` included, so a scheduler app does not need this package as a dependency. `DurableSystemClock` is named `SchedulerSystemClock` there. `normalizeRetry()`, `RowLease`, `PROCESS_REPLICA_ID`, `buildReplayMap()`, `defaultSqlDriver()` and the fault points come only from here.

## Related packages

- [`@spinajs/orm`](../orm/README.md): the driver that `RowLease` and `SqlDbTimeSource` run their statements on.
- [`@spinajs/scheduler`](../scheduler/README.md), [`@spinajs/workflow`](../workflow/README.md), [`@spinajs/idempotency`](../idempotency/README.md) and the outbox of [`@spinajs/queue`](../queue/10-outbox.md): built on this package.
- [`@spinajs/simulation`](../simulation/README.md): a fake clock and the fault points, to test those packages.
