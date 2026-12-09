# Test a schedule with a fake clock

Waiting five minutes for a five-minute schedule is not a test. `FakeClock` replaces both the scheduler's timers and its view of database time, so a test sets the time, ticks the loop once and checks the stored runs, against a real in-memory SQLite database.

## When to use

- A unit or integration test must prove that a job fires at the right time, retries, resumes or pauses.
- You want to check what a run stored (status, result, steps) without running the loop on real timers.
- Time zone, DST or misfire behaviour of your schedules needs a test.

## What you need

- Packages: `@spinajs/scheduler`, `@spinajs/orm-sqlite`, `@spinajs/configuration`, `@spinajs/log`
- `migrateTestDatabase()` from `@spinajs/orm/testing`, which applies the scheduler and queue migrations to the test database
- A test runner (the sample uses `node:assert`; the scheduler's own tests use mocha)

## Steps

1. Register a `FakeClock` for `Clock` and its `dbSource` for `DbTimeSource`, before anything resolves the scheduler.
2. Load a test configuration with two in-memory SQLite connections: the default one for the scheduler tables and `queue`, where `@spinajs/queue` keeps `queue_jobs`. Turn the builtin retention schedule off.
3. Migrate, then resolve `Scheduler` with `autoStart: false`, so nothing ticks on its own.
4. Move the clock, call `tickOnce()`, wait for the started runs with `idle()`, and read the runs through `SchedulerService`.

```ts sample
import assert from 'node:assert/strict';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import '@spinajs/log';
import {
  Clock,
  DbTimeSource,
  FakeClock,
  RunContext,
  Schedule,
  ScheduledTask,
  Scheduler,
  SchedulerService,
} from '@spinajs/scheduler';

@Schedule('cleanup-sessions', { every: '5m' })
export class CleanupSessions extends ScheduledTask {
  public async execute(ctx: RunContext) {
    return ctx.step('delete expired', async () => ({ deleted: 3 }));
  }
}

const sqlite = (name: string) => ({
  Driver: 'orm-driver-sqlite',
  Filename: ':memory:',
  Name: name,
  Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
});

class TestConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')] },
      scheduler: { retention: { enabled: false } },
    };
  }
}

export async function cleanupRunsEveryFiveMinutes(): Promise<void> {
  const clock = new FakeClock('2026-01-05T10:00:30Z');
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();

  try {
    const scheduler = await DI.resolve(Scheduler, [{ replicaId: 'test', autoStart: false }]);
    const service = await DI.resolve(SchedulerService);

    await scheduler.tickOnce();
    assert.equal((await service.listRuns({ schedule: 'cleanup-sessions' })).total, 0);

    clock.set('2026-01-05T10:05:00Z');
    await scheduler.tickOnce();
    await scheduler.idle();

    const { items } = await service.listRuns({ schedule: 'cleanup-sessions' });
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'succeeded');
    assert.equal(items[0].scheduledAt, '2026-01-05T10:05:00.000Z');
    assert.deepEqual(items[0].result, { deleted: 3 });
  } finally {
    await DI.dispose();
  }
}
```

## How it works

1. `FakeClock` is a `Clock` whose `now()` returns the time you set and whose timers fire only when you `advance()` it; `set()` jumps without firing the timers in between, as after downtime. Its `dbSource` answers the scheduler's database-time reads with the same time, so claims and leases follow the fake time too.
2. An `every` schedule fires at multiples of its interval: started at 10:00:30, a five-minute schedule is next due at 10:05:00.
3. `tickOnce()` runs one loop tick: it reads the (fake) database time, claims what is due and starts the runs. `idle()` resolves when every run this replica started has ended.
4. The runs are real rows in SQLite, so `SchedulerService` reads them exactly as in production: status, result, steps, attempts, errors.

See [Testing your schedules](../../../packages/scheduler/README.md#testing-your-schedules).

## Variations

- **Several replicas.** Resolve `Scheduler` with different `replicaId`s (`[{ replicaId: 'r1', autoStart: false }]`, `'r2'`, …), tick all of them with `Promise.all`, and assert that an occurrence still ran once.
- **Retries and backoff.** Let the task throw, tick, then `clock.set()` past the backoff delay and tick again; `getRun(id).attempts` lists each attempt.
- **Manual runs.** `service.runNow(name, { triggeredBy })` queues a run; the next `tickOnce()` executes it.
- **Timers inside the scheduler.** `await clock.advance(ms)` moves the time and fires the fake timers that fall due, such as lease heartbeats.
- **Declare schedules per test.** `defineSchedule(TaskClass, name, options)` declares a schedule without the decorator, and `undefineSchedule(name)` removes it in `afterEach`, so tests do not leak schedules into each other. Declare before resolving `Scheduler`.
- **Time zones and DST.** Give the schedule a `timezone` and a cron, set the clock around a DST transition, and assert the `scheduledAt` of the runs.

## Pitfalls

- **Register the clock first.** `Clock` and `DbTimeSource` must be registered before `Scheduler` or `SchedulerService` is resolved; an instance resolved earlier keeps the real clock.
- **Forgetting `autoStart: false`** starts the loop on resolve. Its ticks then also fire from `clock.advance()`, next to your own `tickOnce()` calls, and the test no longer controls when a tick happens.
- **The `queue` connection.** `@spinajs/scheduler` imports `@spinajs/queue`, whose `queue_jobs` model and migrations use the connection named `queue`. Give the test database that connection, as above.
- **Dispose between tests.** `DI.dispose()` stops the scheduler, its timers and the database connections; a test that skips it leaks them into the next one.
- **Not production API.** `PARITY_CASES` and `runParityCases`, also exported, are test helpers for `@spinajs/scheduler-http`.

## See also

- [Testing your schedules](../../../packages/scheduler/README.md#testing-your-schedules)
- [Run a recurring job once across replicas](01-run-a-recurring-job.md)
- [Retry a failed job and resume where it stopped](02-retry-and-resume.md)
