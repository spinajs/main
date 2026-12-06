# Run a recurring job once across replicas

Declare a class with `@Schedule`, put it in a schedules folder and resolve `Scheduler` at boot. Every replica runs the loop, but each occurrence runs exactly once, decided by an atomic update on the app database, with no broker and no leader election. Each execution is stored as a run with its steps, progress and result.

## When to use

- A job must run every few minutes, at a cron time or once at a given instant.
- The app runs on several replicas and the job must not run twice per occurrence.
- You want to see what each run did, how long it took and why it failed, without writing that tracking yourself.

## What you need

- Packages: `@spinajs/scheduler`, an ORM driver (`@spinajs/orm-postgres`, `@spinajs/orm-mysql` or `@spinajs/orm-sqlite`)
- The scheduler migrations applied to the `default` connection: `npx spinajs migrate-up`
- See [Install](../../../packages/scheduler/README.md#install) and the [configuration reference](../../../packages/scheduler/docs/configuration.md)

## Steps

1. Write the task: extend `ScheduledTask`, implement `execute(ctx)` and declare the timing with `@Schedule(name, options)`. Wrap each phase in `ctx.step()` so the run records it, and pass `ctx.signal` to I/O so a cancel or a shutdown stops it.

```ts sample
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

interface Invoice {
  id: number;
  email: string;
}

async function loadOverdue(): Promise<Invoice[]> {
  return [{ id: 1, email: 'ana@example.com' }];
}

async function sendReminder(invoice: Invoice, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error(`reminder for invoice ${invoice.id} aborted`);
}

@Schedule('overdue-reminders', {
  cron: '0 9 * * 1-5',
  timezone: 'Europe/Warsaw',
  jitter: '30s',
  misfire: 'run-once',
  overlap: 'skip',
})
export class OverdueReminders extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const invoices = await ctx.step('load invoices', () => loadOverdue());

    await ctx.step('send reminders', async (s) => {
      for (const [i, invoice] of invoices.entries()) {
        s.progress({ done: i, total: invoices.length, message: `invoice ${invoice.id}` });
        await sendReminder(invoice, ctx.signal);
      }
    });

    // The return value is stored as the run's result.
    return { reminded: invoices.length };
  }
}
```

2. Add the folder of your compiled schedule files to `system.dirs.schedules`. The scheduler imports every file in it at boot, so the decorators run. The shipped list is empty; your entry is appended to it.

```ts sample
import { join } from 'path';

const config = {
  system: {
    dirs: {
      schedules: [join(process.cwd(), 'dist', 'schedules')],
    },
  },
};

export default config;
```

3. Resolve `Scheduler` once at boot, in every process that should run jobs. It validates every schedule, syncs them to the `__scheduler` table and starts the loop. Resolve it after the ORM is configured, at the top level of the boot code, not inside a request or a transaction.

```ts sample
import { DI } from '@spinajs/di';
import { Scheduler } from '@spinajs/scheduler';

export async function startJobs(): Promise<Scheduler> {
  const scheduler = await DI.resolve(Scheduler);
  process.once('SIGTERM', () => void DI.dispose());
  return scheduler;
}
```

4. Check the result from any machine that can reach the database:

```bash
npx spinajs scheduler:list
npx spinajs scheduler:runs overdue-reminders --limit 5
npx spinajs scheduler:run:show <run id>
```

## How it works

1. Every tick (`scheduler.tick`, default `1000` ms) each replica reads database time once and looks for schedules whose `NextRunAt` is due.
2. A replica claims an occurrence with one `UPDATE … WHERE NextRunAt = :expected AND (lease free)` that also advances `NextRunAt`. Only one replica's update matches, so only one runs the occurrence. Clock skew between replicas does not matter, because the comparison uses database time.
3. The winner inserts a run row, holds a lease on it and renews the lease every `leaseTtl / 3`. If that replica dies, the run is reaped after `leaseTtl` and, with a retry policy, retried elsewhere.
4. `execute(ctx)` runs. Steps, progress, messages and log lines are journaled; the run ends `succeeded`, `failed`, `aborted` or `dead`.
5. On `DI.dispose()` the scheduler stops claiming, aborts running runs with reason `shutdown` and waits up to `shutdownGrace` for them.

See [Guarantees](../../../packages/scheduler/README.md#guarantees), [Time](../../../packages/scheduler/README.md#time) (time zones and DST) and [Misfire and overlap](../../../packages/scheduler/README.md#misfire-and-overlap).

## Variations

- **Other timings.** `every: '5m'` (whole seconds, at least `1s`), `at: '2027-01-01T00:00:00Z'` (once), `manual: true` (only on demand, see [Start a run on demand](03-run-on-demand.md)). A cron may have a sixth, seconds field.
- **Missed occurrences.** After downtime, `misfire: 'skip'` records one `misfired` run and moves on, `'run-once'` (the default) runs the latest missed occurrence once, `'catch-up(3)'` runs up to the last three.
- **Overlap.** `overlap: 'skip'` (the default) records a `skipped` run while one is still in progress; `overlap: 'queue'` keeps one `queued` run behind it.
- **Run on every replica.** `runOn: 'all'` fires from local timers on each replica, for per-process work such as refreshing an in-memory cache. Such runs take no lease, ignore `misfire` and get no automatic retries.
- **Change timing per environment, without code.** A `scheduler.schedules` entry with the schedule's name overrides the decorator; setting any of `cron`/`every`/`at`/`manual` replaces its timing. An entry with `task: '<ClassName>'` creates a second schedule from the same class.

```ts sample
import type { ConfigScheduleEntry } from '@spinajs/scheduler';

const schedules: ConfigScheduleEntry[] = [
  { name: 'overdue-reminders', cron: '0 7 * * *' },
  { name: 'overdue-reminders-weekend', task: 'OverdueReminders', cron: '0 10 * * 6,0', timezone: 'Europe/Warsaw' },
  { name: 'scheduler-retention', enabled: false },
];

export default { scheduler: { schedules } };
```

- **API-only processes.** A process that serves the HTTP API or runs CLI commands resolves `SchedulerService` instead and never starts the loop. `scheduler.enabled: false` also keeps `Scheduler` from starting it.
- **Wrap every run.** A `ScheduleRunHook` wraps the body of each run the loop executes; `@spinajs/tenancy/scheduler` uses one to run a tenant's schedule instance inside that tenant. See [Run hooks and the tenant of a run](../README.md#run-hooks-and-the-tenant-of-a-run) and [Scheduled runs in a tenant](../../tenancy/08-scheduler.md).

## Pitfalls

- **The class is never imported.** A schedule file outside `system.dirs.schedules` that nothing imports declares nothing; `scheduler:list` does not show it. List the compiled folder (`dist/...`), not the TypeScript sources.
- **Boot fails with `ScheduleValidationError`.** It lists every invalid schedule at once: a bad cron, an unknown time zone, a duplicate name, a name over 128 characters, an invalid `params` schema. Fix them all before the loop starts.
- **Data in step names.** Step names label the `scheduler_step_duration_seconds` metric and the step spans. `` `invoice-${id}` `` grows the series without bound; keep names fixed and put the id into `s.progress()` or `ctx.message()`.
- **Removing a schedule from code** leaves its row until a loop replica that no longer knows it boots and marks it orphaned; `scheduler:prune` then deletes it.
- **MySQL.** Exactly-once relies on mysql2's default `CLIENT_FOUND_ROWS` flag. Do not turn it off for the scheduler's connection.
- **Pending migrations.** Every `scheduler:*` command boots the ORM and fails while a migration is pending. Run `npx spinajs migrate-up` first.

## See also

- [`@spinajs/scheduler` package reference](../../../packages/scheduler/README.md)
- [Configuration reference](../../../packages/scheduler/docs/configuration.md)
- [Retry a failed job and resume where it stopped](02-retry-and-resume.md)
- [Test a schedule with a fake clock](08-test-with-a-fake-clock.md)
