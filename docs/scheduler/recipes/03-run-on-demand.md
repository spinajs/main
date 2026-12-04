# Start a run on demand with parameters

Some jobs have no timetable: an admin rebuilds one customer's search index, support re-sends a report. Declare the schedule `manual: true` with a JSON Schema for its parameters, then start it from code with `SchedulerService.runNow()` or from a terminal with `scheduler:run`. The run is tracked like a timed one, records who started it, and can be awaited or followed live.

## When to use

- An admin action or an endpoint must start a job and get its result or its run id.
- Operators need to run a job by hand, with parameters, from a terminal or a cron of the host.
- A timed job must also be startable now, outside its timetable.

## What you need

- Packages: `@spinajs/scheduler`
- At least one process running the scheduler loop, which executes queued runs ([Run a recurring job once across replicas](01-run-a-recurring-job.md)). Without one, use `scheduler:run --local`.

## Steps

1. Declare the schedule with `manual: true` and a `params` schema. Parameters are validated against it before the run is created; the schema also coerces values and fills defaults.
2. Read the parameters from `ctx.params` and who asked from `ctx.triggeredBy`.
3. Resolve `SchedulerService` and call `runNow(name, { params, triggeredBy, wait })`. Handle the errors that describe a refused run.

```ts sample
import { DI } from '@spinajs/di';
import {
  InvalidRunParams,
  RunConflict,
  RunContext,
  Schedule,
  ScheduledTask,
  SchedulePaused,
  SchedulerService,
} from '@spinajs/scheduler';

@Schedule('reindex-customer', {
  manual: true,
  params: {
    type: 'object',
    properties: {
      customerId: { type: 'integer', minimum: 1 },
      full: { type: 'boolean', default: false },
    },
    required: ['customerId'],
    additionalProperties: false,
  },
  timeout: '10m',
})
export class ReindexCustomer extends ScheduledTask {
  public async execute(ctx: RunContext) {
    const customerId = Number(ctx.params.customerId);
    const full = ctx.params.full === true;
    ctx.message(`reindexing customer ${customerId} for ${ctx.triggeredBy?.name ?? ctx.triggeredBy?.id ?? 'the scheduler'}`);

    const documents = await ctx.step('reindex', async () => (full ? 120 : 12));
    return { customerId, documents };
  }
}

export type ReindexAnswer =
  | { ok: true; runId: string; status: string | undefined; result: unknown }
  | { ok: false; reason: string };

export async function reindexCustomer(customerId: number, admin: { id: string; name: string }): Promise<ReindexAnswer> {
  const scheduler = await DI.resolve(SchedulerService);
  try {
    const { runId, run } = await scheduler.runNow('reindex-customer', {
      params: { customerId, full: true },
      triggeredBy: { kind: 'user', id: admin.id, name: admin.name },
      wait: { timeoutMs: 30_000 },
    });
    return { ok: true, runId, status: run?.status, result: run?.result };
  } catch (err) {
    if (err instanceof InvalidRunParams) return { ok: false, reason: err.errors.map((e) => `${e.path} ${e.message}`).join('; ') };
    if (err instanceof RunConflict) return { ok: false, reason: `already running as ${err.runId ?? 'another run'}` };
    if (err instanceof SchedulePaused) return { ok: false, reason: `${err.schedule} is paused` };
    throw err;
  }
}
```

4. Start the same run from a terminal. `--param` values are strings; the schema coerces them.

```bash
npx spinajs scheduler:run reindex-customer --param customerId=42 --param full=true --wait
npx spinajs scheduler:run reindex-customer --params '{"customerId":42}' --follow
npx spinajs scheduler:run reindex-customer --param customerId=42 --local --json
```

`--wait` exits `0` only when the run succeeded; `--follow` streams steps and progress until it ends; `--local` claims and executes the run in the CLI process, so no loop needs to be running.

## How it works

1. `runNow` finds the schedule (`ScheduleNotFound` otherwise), validates the params (`InvalidRunParams`), refuses a hard-paused schedule (`SchedulePaused`) and refuses while the schedule has a queued, running or `retrying` run (`RunConflict`), unless `force: true`.
2. It inserts a `queued` run with trigger `manual` and the caller's `triggeredBy`, and wakes the loop of its own process, if one runs there. Any replica's loop may claim and execute the run.
3. With `wait`, it waits until the run ends and returns it as `run`. `{ timeoutMs }` stops the waiting, not the run: `run` then shows it still in progress.

The errors carry HTTP statuses and CLI exit codes: `InvalidRunParams` 400 / exit 2, `RunConflict` and `SchedulePaused` 409 / exit 3, `ScheduleNotFound` 404 / exit 4 (`httpStatusForError()`, `exitCodeForError()`). See [Manual runs, cancel, pause](../../../packages/scheduler/README.md#manual-runs-cancel-pause) and [CLI](../../../packages/scheduler/README.md#cli).

## Variations

- **Follow a run live.** `subscribe()` replays the run's events, then streams new ones from any replica:

```ts sample
import { DI } from '@spinajs/di';
import { isTerminalEvent, SchedulerService } from '@spinajs/scheduler';

export async function followRun(runId: string): Promise<void> {
  const scheduler = await DI.resolve(SchedulerService);
  await new Promise<void>((done) => {
    const pending = scheduler.subscribe({ runId }, (event) => {
      if (event.type === 'progress') console.log(`${event.progress}% ${event.message ?? ''}`);
      if (event.type === 'step-end') console.log(`step ${event.step}: ${event.status}`);
      if (isTerminalEvent(event)) {
        void pending.then((unsubscribe) => unsubscribe());
        done();
      }
    });
  });
}
```

- **Run a timed schedule now.** `runNow` works on any schedule, not only `manual` ones; a schedule without a `params` schema rejects any parameters.
- **Run even if one is in progress.** `force: true` skips the conflict check. On an `overlap: 'skip'` schedule the forced run does not take the schedule lease and may overlap the other one.
- **Over HTTP.** `@spinajs/scheduler-http` exposes the same calls, guarded by the `scheduler:run` permission; see its [README](../../../packages/scheduler-http/README.md).
- **Track work that is not a schedule's task.** `runInline` records arbitrary code as a run of a schedule: [Track work you run yourself as a run](04-track-inline-work.md).

## Pitfalls

- **No loop, no run.** `runNow` only queues; a run stays `queued` until a process with a running `Scheduler` claims it. In a deployment without one, use `scheduler:run --local`.
- **`wait` without a limit** blocks the caller until the run ends, however long that is. Pass `{ timeoutMs }` in request handlers.
- **Parameters on a schedule without `params`** are rejected with `InvalidRunParams` (`schedule '…' takes no parameters`).
- **A hard pause blocks manual runs; a plain pause does not.** `scheduler:pause <name>` stops only timed firing.

## See also

- [Using the service](../../../packages/scheduler/docs/configuration.md#using-the-service)
- [Manual runs, cancel, pause](../../../packages/scheduler/README.md#manual-runs-cancel-pause)
- [Inspect, cancel, retry and pause runs](05-operate-runs.md)
- [Track work you run yourself as a run](04-track-inline-work.md)
