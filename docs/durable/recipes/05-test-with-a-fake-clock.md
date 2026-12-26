# Test lease and retry timing with a fake clock

A lease that expires after a minute, a renewal every 20 seconds, a retry in four minutes: none of that should take real time in a test. `FakeClock` from `@spinajs/durable/testing` replaces the timers and the database time of everything that takes a `Clock`, and moves only when the test says so.

## When to use

- You test code built on `Heartbeat`, `DbClock` or `Clock.sleep()`.
- A test must prove what happens when the database clock differs from the replica's own clock.
- A test must simulate downtime: the process was paused, and timers that should have fired did not.

## What you need

- Packages: `@spinajs/durable`, `@spinajs/di`
- A test runner (the samples use `node:assert`; the durable package's own tests use mocha)

## Steps

1. Create a `FakeClock` at a fixed start time and pass it wherever a `Clock` is taken. Here it drives a `Heartbeat` whose renewals fail, as when the database is away.
2. `advance(ms)` moves the time and fires every timer due on the way, awaiting the promises they start.

```ts sample
import assert from 'node:assert/strict';
import { Heartbeat } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';

export async function leaseIsLostAfterATtlOfFailedRenewals(): Promise<void> {
  const clock = new FakeClock('2026-12-13T09:00:00Z');
  let renewals = 0;
  let lost = 0;

  const heartbeat = new Heartbeat({
    timers: clock,
    now: () => clock.now(),
    intervalMs: 1_000,
    renewEveryMs: 20_000,
    leaseTtlMs: 60_000,
    needsFlush: () => false,
    renew: async () => {
      renewals++;
      throw new Error('database unreachable');
    },
    onLost: () => lost++,
    onCancel: () => undefined,
  });

  heartbeat.start();
  await clock.advance(59_000);
  assert.equal(lost, 0);
  assert.ok(renewals > 1, 'failed renewals are retried on later ticks');

  await clock.advance(1_000);
  assert.equal(lost, 1);

  const after = renewals;
  await clock.advance(10_000);
  assert.equal(renewals, after, 'no renewals once the lease is lost');
  await heartbeat.stop();
}
```

3. To test code that resolves `Clock` and `DbClock` from DI, register the fake for `Clock` and its `dbSource` for `DbTimeSource` before anything resolves them. `dbSkewMs` makes the database run ahead of (or behind) the replica.

```ts sample
import assert from 'node:assert/strict';
import { DI } from '@spinajs/di';
import { Clock, DbClock, DbTimeSource } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';

export async function dbClockFollowsTheDatabase(): Promise<void> {
  const clock = new FakeClock('2026-12-13T09:00:00Z');
  clock.dbSkewMs = 45_000;
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);

  const dbClock = DI.resolve(DbClock);
  const dbNow = await dbClock.sync();
  assert.equal(dbNow, Date.parse('2026-12-13T09:00:45Z'));
  assert.equal(dbClock.offset, 45_000);

  await clock.advance(10_000);
  assert.equal(dbClock.now(), Date.parse('2026-12-13T09:00:55Z'));
}
```

4. Simulate downtime with `set()`: it moves the time without firing the timers in between, as if the process had been paused. The next tick then sees a lease that ran out.

```ts sample
import assert from 'node:assert/strict';
import { Heartbeat } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';

export async function pausedProcessLosesItsLease(): Promise<void> {
  const start = Date.parse('2026-12-13T09:00:00Z');
  const clock = new FakeClock(start);
  let renewals = 0;
  let lost = false;

  const heartbeat = new Heartbeat({
    timers: clock,
    now: () => clock.now(),
    intervalMs: 1_000,
    renewEveryMs: 20_000,
    leaseTtlMs: 60_000,
    needsFlush: () => false,
    renew: async () => (renewals++, { ok: true, cancelRequested: false }),
    onLost: () => (lost = true),
    onCancel: () => undefined,
  });

  heartbeat.start();
  assert.equal(clock.pendingTimers, 1);

  clock.set(start + 90_000);
  await clock.advance(1_000);
  assert.equal(lost, true);
  assert.equal(renewals, 0);
  await heartbeat.stop();
}
```

## How it works

1. `FakeClock` extends `Clock` and runs on its own `@sinonjs/fake-timers` clock. The global timers stay real, so mocha's timeouts and the database driver keep working.
2. `advance(ms)` is `tickAsync`: it fires the due timers in order and lets their promises settle between them. `set(to)` changes the time only; `pendingTimers` counts the timers still scheduled.
3. `dbSource` is a `FakeDbTimeSource` that reports `clock.now() + clock.dbSkewMs`. `DbClock.sync()` stores the difference as `offset`, and `now()` adds it to the fake local time.
4. Every component that takes time from `Clock` and `DbClock` (the scheduler, the workflow engine, your own code that resolves them) follows the fake once it is registered.

See the example under [Testing with a fake clock](../README.md#testing-with-a-fake-clock).

## Variations

- **Backoff without jitter.** `computeBackoff(retry, attempt, () => 0.5)` returns the exact delay, so a test can assert `30_000`, `60_000`, `120_000`.
- **A database that fails to answer.** Register your own `DbTimeSource` subclass whose `read()` rejects, to test what your code does when `DbClock.sync()` throws.
- **Scheduler and workflow tests.** The same registration drives them; see [Test a schedule with a fake clock](../../scheduler/recipes/08-test-with-a-fake-clock.md).

## Pitfalls

- **Registering too late.** `DbClock` is a singleton, and a service that injects `Clock` keeps the instance it got. Register the fake before the first resolve, or start each test from a fresh container ([Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)).
- **Database I/O does not run on fake time.** A query behind a fired timer completes on real I/O after `advance()` returns. Await the work itself (`heartbeat.flush()`, `heartbeat.stop()`), or poll for the result.
- **`Date.now()` in the code under test** ignores the fake clock. Take time from `Clock.now()` or `DbClock.now()`.

## See also

- [Keep a lease alive while long work runs](02-keep-a-lease-alive.md)
- [Simulate a crash at a named fault point](06-inject-faults.md)
- [Test a schedule with a fake clock](../../scheduler/recipes/08-test-with-a-fake-clock.md)
