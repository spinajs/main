# Scheduled task

A task that runs every night on one replica, records its steps and never overlaps a run still in progress. Packages: `@spinajs/scheduler`, `@spinajs/orm`.

## The code

```ts sample title="src/schedules/rebuild-index.ts"
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('rebuild-index', { cron: '0 3 * * *', timezone: 'Europe/Warsaw', overlap: 'skip' })
export class RebuildIndex extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const ids = await ctx.step('load documents', () => loadDocumentIds());
    await ctx.step('index', async (step) => {
      for (const [i, id] of ids.entries()) {
        step.progress({ done: i, total: ids.length });
        await indexDocument(id, ctx.signal);
      }
    });
    return { documents: ids.length };
  }
}

async function loadDocumentIds(): Promise<number[]> {
  return [1, 2, 3];
}

async function indexDocument(id: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
}
```

```ts sample title="src/config/system.ts"
import { join } from 'node:path';

export default {
  system: {
    dirs: { schedules: [join(process.cwd(), 'lib', 'schedules')] },
  },
};
```

```ts sample title="src/index.ts"
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Scheduler } from '@spinajs/scheduler';

for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
  await bootstrapper.bootstrap();
}
await DI.resolve(Configuration);
await DI.resolve(Orm);
await DI.resolve(Scheduler);
```

The scheduler keeps its state in the database: run `npx spinajs migrate-up` once, which applies the migrations the package ships on the `default` connection.

## What happens

1. `DI.resolve(Scheduler)`, after the ORM, imports the files under `system.dirs.schedules`, validates every schedule (a bad cron or an unknown time zone fails the boot with `ScheduleValidationError`), stores them and starts the loop.
2. At 3:00 Warsaw time one replica claims the occurrence; the claim and the next run time change in one statement, so two replicas never both run it.
3. `overlap: 'skip'` drops an occurrence while the previous run of `rebuild-index` still holds the lease.
4. Each `ctx.step()` is a named, timed row of the run; `step.progress()` rolls up into the run's progress. The return value is stored as the run's result.
5. `ctx.signal` is aborted on cancel, timeout, lease loss or shutdown. `DI.dispose()` stops the loop and aborts running runs with reason `shutdown`.

## Next

- [`@spinajs/scheduler`](../scheduler/README.md): inline runs, tenancy, operator actions and hooks.
- [Queue job](07-queue-job.md): emit a job from a schedule with the `emit` option instead of running it in the scheduler process.
- [CLI command](11-cli-command.md): run maintenance by hand.
