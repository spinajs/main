# Track work you run yourself as a run

`SchedulerService.runInline(schedule, fn)` runs your function now, in the calling process, and records it as a `manual` run of a schedule: with steps, progress, logs, result or error, the same lease that keeps two runs of the schedule apart, metrics, spans and events. The caller gets `fn`'s return value or its error back directly.

## When to use

- A request handler, a CLI command or a queue consumer does work that should show up next to the scheduled runs of the same job.
- Work started by app code must not overlap a scheduled run of the same job.
- You need the result in the calling code right away, not after a queued run was picked up by a loop.

## What you need

- Packages: `@spinajs/scheduler`, `@spinajs/di`
- A schedule to record the runs under. A `manual: true` schedule works when the work has no timetable.
- No scheduler loop: `runInline` executes in the calling process.

## Steps

1. Declare the schedule. Its own `execute()` is not called by `runInline`; it runs for `runNow`, retries and timed occurrences, so share the body.
2. Call `runInline(name, fn, { triggeredBy, params })` with a function that takes the run's `RunContext`.
3. In code deeper down that cannot take `ctx` as a parameter, read it with `currentRunContext()`.
4. Handle `ScheduleOverlap`: another run of the schedule is in progress.

```ts sample
import { DI } from '@spinajs/di';
import { currentRunContext, RunContext, Schedule, ScheduledTask, ScheduleOverlap, SchedulerService } from '@spinajs/scheduler';

async function exportOrders(from: string, to: string): Promise<{ rows: number }> {
  const ctx = currentRunContext();
  ctx?.message(`exporting orders ${from}..${to}`);
  return { rows: 1250 };
}

async function exportBody(ctx: RunContext, from: string, to: string) {
  const exported = await ctx.step('export', () => exportOrders(from, to));
  await ctx.step('upload', async (s) => {
    s.progress(100);
  });
  return exported;
}

@Schedule('orders-export', { cron: '0 1 * * *', overlap: 'skip', timeout: '1h' })
export class OrdersExport extends ScheduledTask {
  public execute(ctx: RunContext) {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    return exportBody(ctx, day, day);
  }
}

export async function exportOnRequest(from: string, to: string, userId: string) {
  const scheduler = await DI.resolve(SchedulerService);
  try {
    return await scheduler.runInline('orders-export', (ctx) => exportBody(ctx, from, to), {
      triggeredBy: `user:${userId}`,
      params: { from, to },
    });
  } catch (err) {
    if (err instanceof ScheduleOverlap) {
      return { busy: true, runId: err.runId };
    }
    throw err;
  }
}
```

## How it works

1. The schedule's definition is looked up (`ScheduleNotFound` for an unknown name, `SchedulePaused` when it is hard-paused). A schedule whose class was imported after boot is adopted on first use.
2. The schedule lease is taken without waiting, whatever the schedule's `overlap`. When another run holds it, `ScheduleOverlap` (a `RunConflict`: HTTP 409, CLI exit 3) is thrown and nothing is written.
3. A run row is inserted already `running` and leased to this process, trigger `manual`, `TriggeredBy` `{ kind: 'service', id: opts.triggeredBy }` (default `{ kind: 'system', id: 'inline' }`), `Params` from `opts.params`. No loop can claim it.
4. `fn(ctx)` runs under the run heartbeat and the schedule's `timeout`. `currentRunContext()` returns `ctx` anywhere inside it.
5. The run ends `succeeded` with the value as its result, or `failed` with the error, and the lease is released. Health, error groups, metrics, lifecycle listeners and the `ScheduleRun*` events see it like any other run.
6. The call resolves with the value or rejects with `fn`'s error. A run ended otherwise (cancelled, timed out, lease lost) rejects with `RunAbortedError`, whose `reason` says why.

See [Inline runs](../README.md#inline-runs) for the full contract.

## Variations

- **Cancel an inline run.** `scheduler:cancel <run id>` flags it; the heartbeat aborts `ctx.signal`, and the call rejects with `RunAbortedError` (`reason: 'cancelled'`). Pass `ctx.signal` to the I/O inside `fn` so it actually stops.
- **Know whether code runs inside a run.** `currentRunContext()` is `undefined` outside a run, so a helper can report progress when called from a job and stay silent when called from elsewhere, as `exportOrders` does above.
- **Queue instead of running here.** `runNow` creates a queued run that a loop executes with the schedule's own task and retry policy: [Start a run on demand with parameters](03-run-on-demand.md).

## Pitfalls

- **No automatic retries.** The schedule's `retry` policy does not apply: a retry would run the schedule's task, not `fn`. Retry in the caller if you need to.
- **No emit.** For an emit-mode schedule `fn` runs in process and no queue job is sent.
- **Not wrapped by run hooks.** `fn` runs in the caller's async context: its request store, tenant scope and transaction. `ScheduleRunHook`s (for example the tenant hook of `@spinajs/tenancy/scheduler`) do not wrap it.
- **Not an operator action.** `SchedulerActionHook`s do not see `runInline`; guard the code that calls it instead.
- **A hard pause refuses it** with `SchedulePaused`, like `runNow`.

## See also

- [Inline runs](../README.md#inline-runs)
- [Inside a run: `RunContext`](../../../packages/scheduler/README.md#inside-a-run-runcontext)
- [Start a run on demand with parameters](03-run-on-demand.md)
