# Test a workflow with a fake clock

A refund waits two days for a decision. A test cannot wait two days, and it cannot depend on a worker loop ticking in the background. Register a `FakeClock`, resolve a `WorkflowEngine` yourself, and call `tick()` whenever the test wants the engine to run: each tick runs the due activations to their end, against a real in-memory SQLite database.

## When to use

- A test must prove what a workflow does after a sleep, a timeout, a signal or a retry backoff.
- You want to check the instance's status, result and journal rows, read through `WorkflowService` as in production.
- A test must decide exactly when the engine runs.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/durable` (`FakeClock` is in `@spinajs/durable/testing`), `@spinajs/orm-sqlite`, `@spinajs/configuration`, `@spinajs/log`
- `migrateTestDatabase()` from `@spinajs/orm/testing`, which applies the workflow and queue migrations to the test database
- A test runner (the sample uses `node:assert`; the workflow package's own tests use mocha)

## Steps

1. Register a `FakeClock` for `Clock` and its `dbSource` for `DbTimeSource`, before anything resolves the engine or the service.
2. Load a test configuration with two in-memory SQLite connections: one for the workflow tables (`db.Aliases.workflow`) and `queue`, where `@spinajs/queue` keeps its tables. Set `workflow.enabled: false`.
3. Migrate, then resolve `WorkflowService` and a `WorkflowEngine` with a `replicaId`.
4. Start an instance, call `tick()`, move the clock or send a signal, tick again and assert.

```ts sample
import assert from 'node:assert/strict';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Clock, DbTimeSource } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import '@spinajs/log';
import { Workflow, WorkflowDefinition, WorkflowEngine, WorkflowService, type WorkflowContext } from '@spinajs/workflow';

interface Refund {
  refundId: string;
  amountCents: number;
}

@Workflow('refund-approval')
export class RefundApproval extends WorkflowDefinition<Refund, string> {
  public async run(ctx: WorkflowContext<Refund>): Promise<string> {
    if (ctx.input.amountCents < 5_000) return 'auto-approved';
    const decision = await ctx.waitForEvent<{ approve: boolean }>('decision', { timeout: '2d' });
    if (!decision) return 'expired';
    return decision.payload.approve ? 'approved' : 'rejected';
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
      system: { dirs: { workflows: [] } },
      db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')], Aliases: { workflow: 'sqlite' } },
      workflow: { enabled: false },
    };
  }
}

async function boot(start: string): Promise<{ clock: FakeClock; workflows: WorkflowService; engine: WorkflowEngine }> {
  const clock = new FakeClock(start);
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);
  DI.register(TestConfiguration).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();
  const workflows = await DI.resolve(WorkflowService);
  const engine = await DI.resolve(WorkflowEngine, [{ replicaId: 'test' }]);
  return { clock, workflows, engine };
}

export async function approvedRefundCompletes(): Promise<void> {
  const { workflows, engine } = await boot('2026-03-02T09:00:00Z');
  try {
    const { id } = await workflows.start('refund-approval', { refundId: 'R-1', amountCents: 12_000 }, { id: 'refund:R-1' });
    await engine.tick();
    const waiting = await workflows.get(id);
    assert.equal(waiting?.status, 'waiting');
    assert.equal(waiting?.waitingFor, 'decision');

    await workflows.signal(id, 'decision', { approve: true });
    await engine.tick();
    const done = await workflows.get(id);
    assert.equal(done?.status, 'completed');
    assert.equal(done?.result, 'approved');
  } finally {
    await DI.dispose();
  }
}

export async function unansweredRefundExpires(): Promise<void> {
  const { clock, workflows, engine } = await boot('2026-03-02T09:00:00Z');
  try {
    const { id } = await workflows.start('refund-approval', { refundId: 'R-2', amountCents: 12_000 });
    await engine.tick();

    clock.set('2026-03-04T09:00:01Z');
    await engine.tick();
    const done = await workflows.details(id);
    assert.equal(done?.status, 'completed');
    assert.equal(done?.result, 'expired');
    assert.deepEqual(done?.steps.map((s) => [s.key, s.status]), [['wait:decision#1', 'succeeded']]);
  } finally {
    await DI.dispose();
  }
}
```

## How it works

1. `FakeClock` is a `Clock` whose time moves only when the test moves it. `set()` jumps without firing the timers in between, as after downtime; `advance(ms)` moves the time and fires the fake timers that fall due, such as lease heartbeats. Its `dbSource` answers the engine's database-time reads with the same time, so wake times and timeouts follow the fake clock.
2. `workflow.enabled: false` and not resolving `WorkflowWorker` keep any loop from ticking on its own. The test owns every tick.
3. `WorkflowEngine.tick()` reads the database time, claims the due instances and runs each activation until it completes, fails or parks. It resolves only when they all have.
4. The first tick parks the instance `waiting` with a wake time at the timeout. After `clock.set()` past it, the next tick finds the instance due, the wait resolves `undefined`, and `run` returns `'expired'`.
5. The instances and journal rows are real rows in SQLite, so `WorkflowService.get()` and `details()` read them as in production.

## Variations

- **Retries.** Let a step throw, tick, then `clock.set()` past the backoff and tick again. `details(id).steps` shows the step `retrying`, then `succeeded` or `failed`, with its `attempt`. Give the test configuration `workflow.retry: { attempts: 3, backoff: 'fixed', delay: '10s' }` to make backoffs predictable.
- **Compensations.** Make a later step throw `NonRetryableError`, tick once, and assert `status === 'compensated'` and the order of the `compensate:` keys in `details(id).steps`.
- **Permissioned waits.** Register a test `SignalAuthorizer` with `DI.register(MyAuthorizer).as(SignalAuthorizer)` before `boot()`, then signal with different `principal`s and assert which one the wait accepted.
- **Several replicas.** Resolve engines with different `replicaId`s (`'r1'`, `'r2'`), tick both with `Promise.all`, and assert that each step ran once.
- **Declare workflows per test.** `Workflow(name, options)(Target)` declares a class without the decorator syntax. A declaration is a registration in the container: take `const clean = DI.snapshot()` before the test, and `await DI.restore(clean)` after `DI.dispose()` removes what the test declared. After a restore, the registry finds again only the workflow classes that the files of `system.dirs.workflows` export. Declare before the registry resolves, and use a class of its own per test: a class keeps every declaration made on it.

## Pitfalls

- **Register the clock first.** `Clock` and `DbTimeSource` must be registered before `WorkflowService` or `WorkflowEngine` resolves; an instance resolved earlier keeps the real clock.
- **The `queue` connection.** `@spinajs/workflow` imports `@spinajs/queue`, whose models and migrations use the connection named `queue`. Give the test database that connection, as above.
- **`concurrency` on SQLite.** The engine clamps `workflow.concurrency` to 1 on SQLite and logs a warning; a tick then runs one activation at a time.
- **Dispose between tests.** `DI.dispose()` stops the engine and closes the database connections; a test that skips it leaks them into the next one.

## See also

- [Steps and replay](../01-steps-and-replay.md)
- [Timers and signals](../02-timers-and-signals.md)
- [Test a schedule with a fake clock](../../scheduler/recipes/08-test-with-a-fake-clock.md)
- [Wait for an approval, with reminders and a deadline](02-wait-for-an-approval.md)
