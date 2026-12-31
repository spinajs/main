# `@spinajs/scheduler`

The package reference is [`packages/scheduler/README.md`](../../packages/scheduler/README.md) and its [configuration page](../../packages/scheduler/docs/configuration.md). This folder documents what was added in 4.x.

## Recipes

Step-by-step guides for common tasks, from recurring jobs and resumable retries to emit mode, alerts and tests with a fake clock: [scheduler recipes](recipes/README.md).

## Inline runs

`SchedulerService.runInline(schedule, fn, opts?)` runs `fn` now, in the calling process, as a `manual` run of `schedule`, and resolves with what `fn` returns. It is how app code starts tracked work itself.

```ts sample
import { DI } from '@spinajs/di';
import { RunContext, Schedule, ScheduledTask, SchedulerService } from '@spinajs/scheduler';

@Schedule('rebuild-search-index', { manual: true, overlap: 'skip' })
export class RebuildSearchIndex extends ScheduledTask {
  public async execute(ctx: RunContext): Promise<{ documents: number }> {
    return rebuild(ctx);
  }
}

async function rebuild(ctx: RunContext): Promise<{ documents: number }> {
  return ctx.step('index', () => ({ documents: 0 }));
}

export async function rebuildNow(): Promise<{ documents: number }> {
  const scheduler = await DI.resolve(SchedulerService);
  return scheduler.runInline('rebuild-search-index', (ctx) => rebuild(ctx), { triggeredBy: 'admin-panel' });
}
```

### How it works

1. Finds the schedule's definition. A schedule declared after the registry was built (its class was imported lazily) is adopted on first use and its `__scheduler_schedule` row is inserted. An unknown name throws `ScheduleNotFound`; a hard-paused schedule throws `SchedulePaused`.
2. Takes the schedule lease, whatever the schedule's `overlap`: an inline call never waits. When another run holds the lease, throws `ScheduleOverlap` (a `RunConflict`: HTTP 409, CLI exit 3) and writes nothing. A schedule row that was pruned while its definition lives on is inserted again first. Runs of a `runOn: 'all'` schedule take no schedule lease (`Forced`) and are per replica instead: a call throws `ScheduleOverlap` while this replica already runs the schedule (another inline call, or a live run row leased to this replica, such as the loop's).
3. Inserts the run row already `running` and leased to this process, trigger `manual`, `TriggeredBy` `{ kind: 'service', id: opts.triggeredBy }` (default `{ kind: 'system', id: 'inline' }`), and `Params` from `opts.params` when it is an object. No scheduler loop can claim it.
4. Executes `fn(ctx)` with the run's `RunContext` (also through `currentRunContext()`), under the run heartbeat that renews the run and schedule leases, and with the schedule's `timeout`.
5. Finishes the run (`succeeded` with the value as `Result`, or `failed` with the error), journals it, releases the schedule lease and runs the usual finalizers: health, error groups, metrics and the `ScheduleRun*` events.
6. Resolves with the value, or rejects with the error `fn` threw. A run that ended otherwise (cancelled, timed out, lease lost) rejects with `RunAbortedError`.

### Important behaviour

- **No automatic retries.** The caller gets the failure; the schedule's `retry` policy does not apply to inline runs, because a retry would run the schedule's task, not `fn`.
- **No emit.** An emit-mode schedule's inline run executes `fn` in process; the job is not sent.
- **The schedule's own task is not called.** Only `fn` runs; `execute()` of the schedule class runs for `runNow`, `retry` and timed occurrences.
- **The class name of a schedule adopted late is not checked.** At boot, two schedules whose classes have one name are refused when the container would run one task for both; when the class of the second is imported later, `runInline()` works, but a manual run by the loop of this process may run the task of the other class. Give every `@Schedule` class a name of its own.
- **A crash writes nothing.** When `fn` throws an error carrying `crash: true` (a dead process in tests and the simulation), the run is not finished, nothing is journaled, the leases are not released and the error is rethrown; the run stays `running` until its lease expires and a scheduler loop reaps it. A crash inside `ctx.step()` leaves the step as it was: no `failed` status, no `step-end`. Runs the scheduler loop executes follow the same contract: after a crash the run and its open step stay `running`, nothing more is journaled, no finalizer runs and no lease is released.
- **A failure of the scheduler's own writes rejects with that error.** The schedule lease is released best-effort; the run row keeps its lease until it expires.
- **`SchedulerService` subclasses written before 4.x** inherit a `runInline` that rejects with `MethodNotImplemented`.

## Run hooks and the tenant of a run

A `ScheduleRunHook` wraps the body of every run the scheduler loop executes, and the emit of an emit-mode run. `@spinajs/tenancy/scheduler` registers one that enters the tenant of the run's schedule instance; an application can register its own the same way.

```ts
import { Injectable } from '@spinajs/di';
import { ScheduleRunHook } from '@spinajs/scheduler';
import type { ScheduleRunInfo } from '@spinajs/scheduler';

@Injectable(ScheduleRunHook)
export class RunLogHook extends ScheduleRunHook {
  public aroundRun<T>(run: ScheduleRunInfo, next: () => Promise<T>): Promise<T> {
    console.log(`run ${run.runId} of ${run.schedule}, tenant ${run.tenant?.id ?? 'none'}`);
    return next();
  }
}
```

### How it works

1. The executor claims the run, journals the attempt and starts its `run` span (see Tracing).
2. Every registered `ScheduleRunHook` is resolved for this attempt (`DI.resolve(Array.ofType(ScheduleRunHook))`) and sorted by `order`: the lowest is outermost; among hooks of one order the first registered is outermost.
3. Each hook gets `{ runId, schedule, tenant }`. `tenant` is `{ id }` of the run row's `Tenant`, the instance the run was claimed for, or `undefined` for the global instance. The object and its `tenant` are frozen.
4. The innermost `next()` runs the task's `execute(ctx)`, or the emit of the job in emit mode. For a tenant's run it first asks the tenant source (`ScheduleTenancy.visibility()`) where it is: anywhere but that run's tenant, the attempt fails with `InvalidOperation` (`… belongs to tenant 'acme' and its body would start with scope 'none'; a ScheduleRunHook did not enter the tenant or left it`) and the task does not start.
5. A hook that throws fails the attempt like an error of the task: the run is retried, fails or pauses the instance under the schedule's own rules.

### Important behaviour

- **A tenant run needs a tenant source whose hook is registered.** A run of a tenant's instance is refused while no `ScheduleTenancy` other than the default `NoScheduleTenancy` is registered, or while the one registered answers `entersRuns()` with `false` (for `@spinajs/tenancy/scheduler`: its `TenantScheduleRunHook` is not registered): the attempt fails with `InvalidOperation` (`… belongs to tenant 'acme' and no ScheduleRunHook is registered or no tenant source is installed to enter it …`) and the task does not run. The loop of such a process does not even fire or claim the run: it stays due for a replica that can enter its tenant, nothing is counted, nothing is paused (see "Per-tenant schedules"); this refusal is the backstop for a run started another way. Every process that runs the scheduler loop imports `@spinajs/tenancy/scheduler`. A run of the global instance needs none and runs as before.
- **The body of a tenant's run starts only inside that tenant.** Three checks divide the work. Before the loop fires or claims a tenant's run it asks the tenant source (`entersRuns()`): no source, or one whose entering hook is not registered, leaves the work due. At the start of an attempt the refusal above names the same missing piece for a run that got there anyway. Inside the innermost `next()` the body's scope is checked (step 4): a hook that left the tenant or entered another fails the attempt, counted under the schedule's rules, with the message naming where the body would have started.
- **`RunContext.tenant`** is the tenant of the run's instance, read from the run row; a task changing it changes nothing for the hooks, the next attempt or the next run.
- **Abort listeners run inside the hooks.** A listener a task adds to `ctx.signal` runs in the async context of the task's body, not in that of the timer, heartbeat, shutdown or caller (`cancel`) that aborted the run.
- **Inline runs are not wrapped.** `runInline` runs `fn` in the scope of the code that called it.
- **`ctx.log` names its run.** It writes to the logger `SCHEDULER` with the fields `runId`, `schedule`, `attempt` and `step`, also from a listener that fires outside the body. The lines of your own loggers do not carry these fields.
- **What runs outside the hooks**: the claim, the journal, the heartbeat, the finalizers and the `ScheduleRun*` events of the run; they run with no request store, no trace parent and no transaction, whoever resolved or woke the loop (`runNow`, `retry` and `retryFailed` wake it from inside a request, a command or a transaction, and every later tick of its timer too). Only the definition sync, which writes the schedule rows while the `Scheduler` resolves, runs in the context of the caller: resolve the `Scheduler` at boot.

## Per-tenant schedules

`@Schedule(name, { tenancy: 'each' })` (or `tenancy: 'each'` on a configured schedule) gives every active tenant its own instance of the schedule: its own next run, lease, pause, failure count and misfire handling. The default `tenancy: 'none'` is the one global instance. The tenants come from the port `ScheduleTenancy`; `@spinajs/tenancy/scheduler` implements it on the tenant registry.

### How it works

1. Every `scheduler.tenancy.reconcileInterval` (60 s) the loop asks `ScheduleTenancy.activeTenants()`: a tenant without an instance gets one, starting at the next occurrence (no catch-up), the instance of a tenant that is no longer active is orphaned, and an orphaned instance of a tenant that is active again is revived with the next occurrence after that moment, its pause and failure count kept. One pass writes at most 500 rows; a longer pass goes on at the next tick.
2. A due instance runs like a global schedule, inside its tenant (see "Run hooks and the tenant of a run").
3. One replica runs at most `scheduler.tenancy.concurrency` (10) runs of tenant instances at once; a due instance beyond it stays due for a later tick or another replica.

### Important behaviour

- **Without a tenant source** a per-tenant schedule has no instance and never runs; the registry logs an error naming `@spinajs/tenancy/scheduler` at boot. Import it in every process that runs the scheduler loop: a replica without it leaves the instances the other replicas created alone and neither fires nor claims them: they stay due for a replica that has it; the error the registry logs at boot is the only sign.
- **A schedule is global or per tenant, not both.** Changing `tenancy` orphans the rows of the other kind at the next boot, and the loop never fires such a row; `scheduler:prune` deletes them. The rule is checked when an occurrence fires, not when a queued run is claimed: a queued run written before the change still runs once.
- **A tenant suspended between two passes** keeps its instance until the next pass; a run of it in that window is refused by the run hook (see "Run hooks and the tenant of a run") and counts as a failure of the instance. With `pauseAfterFailures` that failure can pause the instance, and the pause stays after the tenant is active again: resume it inside the tenant.
- **A tenant source that fails** changes nothing in that pass (the error is logged, the pass is tried again after `reconcileInterval`). **One that answers an empty list** cannot be told from "no tenant is active": every instance is orphaned and a warning names the moment. A prune across all tenants in that window deletes the instances, and with them their pause state and failure count; they come back fresh once the tenants are listed again.
- **Cost of a fan-out.** Every tick reads every due row; with 10,000 tenants due at once and `concurrency` 10, the backlog is read again on each tick until it drains (about 10 million row reads for one fan-out when a run lasts a tick).
- `tenancy: 'each'` cannot be combined with `runOn: 'all'`.
- **A deleted tenant's rows** go with `deleteScheduleTenantRows(tenant)`: its instances, then its runs with their attempts, steps and journal, in pages of 500 runs, then every attempt, step and journal row whose run is gone (what a run in flight wrote after its run was deleted); it answers how many rows it removed and refuses `''` (the global instances). The instances and the pages of runs are found by indexes led by `Tenant` (`__scheduler_tenant`, `__scheduler_run_tenant`, migration `Scheduler_2026_12_16_00_00_00`), so the cost follows the tenant's rows, not the tables'; they also narrow a tenant's listings to its own rows (a tenant's runs are still sorted by `CreatedAt`). Error groups are kept by schedule name and stay. `@spinajs/tenancy/scheduler` calls it when a tenant is deleted (see [the tenant's deletion](../tenancy-orm/08-export-and-delete.md#what-a-deletion-leaves)).

### What the service shows in each scope

What `SchedulerService`, the CLI and `@spinajs/scheduler-http` show and reach depends on the caller's tenant scope (the port's `visibility()`):

- **Inside a tenant** (`spinajs scheduler:pause close-day --tenant acme`, a request of tenant `acme`): that tenant's instances and runs. A schedule named alone is that tenant's instance of a per-tenant schedule; a global schedule is `ScheduleNotFound`. No error groups (`listErrors` answers `[]`), no schedule-wide event streams, no `prune`.
- **With no tenant scope**: the global schedules, their runs and the error groups of schedules that hold no tenant. A tenant's run is `RunNotFound` for `getRun`, `cancel`, `retry` and `subscribe({ runId })`; `prune` deletes the orphaned global rows (the retention purge runs as before); naming a per-tenant schedule throws `ScheduleTenantRequired`.
- **Across all tenants** (`runAcrossTenants(reason, …)`, `spinajs scheduler:list --all-tenants "<reason>"`): every instance, listed with its `tenant`, every run and error group; `prune` also deletes the orphaned instances of tenants. A per-tenant schedule named alone still needs a tenant.

`@spinajs/scheduler-http` checks its permissions in the same scope: at `tenant:<id>` inside a tenant, at `$global` otherwise and for error groups, schedule streams and `prune` ([permissions](../scheduler-http/README.md#permissions)).

`ScheduleInfo.tenant` and `RunInfo.tenant` name the tenant of an instance and of its runs; they are absent for a global schedule. The refusals (`SchedulerScopeRefused`, an `InvalidArgument`, `ScheduleTenantRequired` among them) have the error code `tenant-scope`: HTTP 400, CLI exit code 5. Inline runs (`runInline`) record the instance of the caller's scope.

An application without tenants sees every schedule and run, as before: all of them belong to no tenant. With `scheduler.cli.http` set, the CLI's `--tenant` and `--all-tenants` do not travel to the remote service, which answers in the scope of the HTTP request.

## Action hooks

A `SchedulerActionHook` wraps every operator action a caller takes through `SchedulerService`: `runNow`, `cancel`, `retry`, `retryFailed`, `pause`, `resume`, `setErrorStatus` and `prune`, their checks included. The CLI and `@spinajs/scheduler-http` call only the service, so a hook sees every action they take. A hook sees who asked for what, can refuse the action, and sees what the action did or the error it failed with. `@spinajs/audit-scheduler` registers one that records each action in the audit trail.

```ts sample
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { SchedulerActionHook } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';

@Injectable(SchedulerActionHook)
export class OfficeHoursPrune extends SchedulerActionHook {
  public aroundAction(
    info: SchedulerActionInfo,
    next: () => Promise<SchedulerActionDetails>,
  ): Promise<SchedulerActionDetails> {
    const hour = new Date().getHours();
    if (info.action === 'prune' && (hour < 8 || hour >= 18)) {
      throw new Forbidden(`prune is allowed between 08:00 and 18:00, asked by ${info.triggeredBy.kind}:${info.triggeredBy.id}`);
    }
    return next();
  }
}
```

### How it works

1. The method builds `SchedulerActionInfo`: `{ action, triggeredBy, request }`, with `request` what the caller asked for (the table below). The info, its `triggeredBy` (a copy of the caller's) and its `request` are frozen and read-only for a hook. The freeze is shallow: nested values of `request`, such as the `params` of `run` and `retry`, are the caller's own objects, which the action validates and stores after the hooks ran, so a hook must not change them.
2. Every registered `SchedulerActionHook` is resolved for this call (`DI.resolve(Array.ofType(SchedulerActionHook))`) and sorted by `order`: the lowest is outermost; among hooks of one order the first registered is outermost.
3. The innermost `next()` runs the action: its checks (`ScheduleNotFound`, `RunConflict`, `SchedulePaused`, `InvalidRunParams`, `InvalidRunState`, …), its writes and the `scheduler audit: <action> by <kind>:<id>` log line. It resolves with `SchedulerActionDetails`, a frozen record of what the action did, and rejects with the action's own error. Every `next()` returns a promise: a hook written without `async` that throws makes the `next()` of the hook outside it reject. While the action's last run has failed, every `next()` rejects with that error, the same instance, even when a hook inside caught it and resolved; a hook can still throw an error of its own instead, or call `next()` again, whose success clears the failure.
4. The caller gets the method's usual result, or the error that left the outermost hook.

| Method | `action` | `request` | details |
|---|---|---|---|
| `runNow(name, o)` | `run` | `{ schedule, force, params }` (`params` is `null` when none was given) | `{ runId, forced, tenant }` |
| `cancel(runId, ctx)` | `cancel` | `{ runId }` | `{ schedule, tenant, status }`, the status before the cancel |
| `retry(runId, o)` | `retry` | `{ runId, fromStep, resume, params }` (`null` when not given) | `{ schedule, tenant, retryRunId, resumed }` |
| `retryFailed(name, since, ctx)` | `retry-failed` | `{ schedule, since }`, `since` as an ISO string when a valid `Date`, else as text | `{ count, runIds, tenant }`, the first 100 ids |
| `pause(name, o)` | `pause` | `{ schedule, hard }` | `{ tenant }` |
| `resume(name, ctx)` | `resume` | `{ schedule }` | `{ resumed, tenant }`: a pause was cleared |
| `setErrorStatus(fingerprint, status, ctx)` | `error-status` | `{ fingerprint, status }` | `{ schedule }` |
| `prune(ctx)` | `prune` | `{}` | `{ orphanedSchedules, runs, logs, errors }` |

`tenant` is the tenant of the run's instance, `null` for the global instance.

### Important behaviour

- **A hook that throws before `next()` refuses the action.** Nothing is checked or written, and the hook's error reaches the caller.
- **`next()` runs the action once.** A hook that resolves without calling it makes the `next()` of every hook outside it, and the call, reject with `InvalidOperation` (`a SchedulerActionHook ended the '<action>' action without running it`), and nothing was done. A hook must settle only after its `next()` settled: one that returns without awaiting `next()` gets that rejection although the action may still complete. A second `next()` while the action runs or after it succeeded rejects with `InvalidOperation` (`… ran the '<action>' action twice`) and does not run it again; the first run stays done. A hook that calls `next()` again after it rejected runs the action again.
- **A hook cannot turn a failed or skipped action into a success**, neither for the caller nor for any hook outside it: an outer hook that records the outcome sees the action's error, or the `InvalidOperation` above when an inner hook resolved without calling `next()`, never a result.
- **`runNow`'s wait is outside the hooks.** With `wait`, the hooks end when the run is queued; the wait for its end follows.
- **Hooks run in the caller's async context**: the HTTP request, the CLI command, the transaction the caller opened.
- **With no hook registered nothing changes**: the same results, errors and log lines.
- **`runInline` is not an action.** It has no operator and is not wrapped.

## Tracing

Every attempt of a run executes under an OpenTelemetry span on the provider `@spinajs/tracing` owns.

- **A run the scheduler loop starts** gets a root span `run <schedule>` (kind INTERNAL): the loop claims the run long after whatever queued it, so it starts a trace of its own. Each `ctx.step(name, …)` gets a child span `step <name>`.
- **An inline run** (`runInline`) gets the same `run` span, as a child of the span that called `runInline`. A failure of its body marks the `run` span and the failing `step` span, never the caller's; the caller's span is marked only by whoever owns it, when the rethrown error reaches it.
- **A run in emit mode** gets a root `run` span too, and publishes its job under it.
- **Attributes.** The `run` span carries `spina.scheduler.run_id`, `spina.scheduler.schedule`, `spina.scheduler.attempt` and `spina.scheduler.trigger`, and `spina.tenant.id` for a run of a tenant's instance (from the run row: the span starts before any run hook); a `step` span carries `spina.scheduler.step`. A step answered from the resume map, whose body does not run again, is marked `spina.scheduler.replayed=true`.
- **Links across retries and resumes.** The `traceparent` of each attempt's `run` span is kept in `__scheduler_run_attempt.TraceParent` (migration `Scheduler_2026_11_16_00_00_00`). An automatic retry links to the previous attempt of the same run; a run that resumes another run (`ResumeFrom`) links to that run's last attempt. Both carry `spina.scheduler.resumed=true`. A link holds only the span context of the continued attempt (trace id, span id, trace flags), no attributes. Attempts written before the migration, or while tracing is disabled, have no `TraceParent` and their successors no link.
- **Failures are recorded by class only.** A step that throws, and a run whose task throws or whose emit fails or times out, set `error.type` to the error's class name and an ERROR status with that name as its message; the error's message, the run's parameters and step results never reach a span. A run ended by a timeout, a lost lease or a cancel settles as aborted and keeps an UNSET `run` span; its reason is in the run's `Reason`. The error's text is in the run's `Error`, in its journal, and in the `run … ended <status>: <Name>: <message>` log line, which is written inside the `run` span and so carries its `traceId` and `spanId`.
- **Names go onto spans verbatim.** The schedule name is in the `run` span's name and attributes, a step name in the `step` span's name and attributes; a name built from parameters or other input puts that input on a span, so keep names to fixed identifiers.
- **A step whose body never settles** after an abort and the grace period leaves its `step` span open: it is never ended and never exported, while the `run` span above it ends.

## Lifecycle listeners

A `SchedulerLifecycleListener` is told when a run starts, is about to be retried and ends, and when a schedule is paused by its failures. None is registered by default; `@spinajs/audit-scheduler` registers one that records run outcomes in the audit trail.

```ts sample
import { Injectable } from '@spinajs/di';
import { SchedulerLifecycleListener } from '@spinajs/scheduler';
import type { SchedulerLifecycleEvent } from '@spinajs/scheduler';

@Injectable(SchedulerLifecycleListener)
export class FailedRunCounter extends SchedulerLifecycleListener {
  public readonly failed = new Map<string, number>();

  public on(event: SchedulerLifecycleEvent): Promise<void> {
    if (event.type === 'run.finished' && event.countsAsFailure) {
      this.failed.set(event.run.schedule, (this.failed.get(event.run.schedule) ?? 0) + 1);
    }
    return Promise.resolve();
  }
}
```

### Events

| `type` | Fields | Raised when |
|---|---|---|
| `run.started` | `run` | an attempt of a run starts (every attempt, retries included) |
| `run.retrying` | `run`, `nextAttemptAt`, `error` | an attempt failed and the run will be retried at `nextAttemptAt` |
| `run.finished` | `run`, `status`, `durationMs`, `error`, `countsAsFailure` | the run ended: `succeeded`, `failed`, `dead`, `aborted`, `skipped`, `misfired` or `emitted` |
| `schedule.paused` | `schedule`, `tenant`, `consecutiveFailures` | the schedule instance was paused by `pauseAfterFailures`; raised after the `run.finished` of the run that paused it, but a listener may receive it first (see below) |

`run` is a frozen `ScheduleRunSnapshot`: `runId`, `schedule`, `tenant` (of the run's schedule instance, `null` for the global one), `trigger`, `triggeredBy` (a frozen copy, `null` for a timed run), `attempt`, `parentRunId`, `scheduledAt`, `startedAt` and `reason` (`null` until the run is aborted, skipped or misfired). Times are epoch milliseconds. `durationMs` is `null` for a run that never started.

### Important behaviour

- **Told after the fact, never awaited by the run.** A listener cannot change, delay or fail a run. `SchedulerSignals.drain()` waits for the deliveries in flight.
- **A listener that throws is logged at `warn`** and the next one is still told. Listeners are resolved on every event and told one after another, in registration order.
- **Every run end is told**, whoever ended it: the executor, the reaper (an expired lease), a `cancel`, the emit mirror, and skipped, misfired and inline runs.
- **`run.started` is not told for a run that never started**: a queued run that is cancelled gets only its `run.finished`.
- **The async context is that of the code that ended the run** (the loop, a request that cancelled it), not the run's own. Do not read the request store for the run's tenant; take `event.run.tenant`.
- **A listener must settle.** Listeners are told one after another, so a listener that never settles holds back every listener after it on that event. Each event is delivered on its own, so while an earlier listener is slow, a later one can receive the events of one run out of order (`run.finished` or `schedule.paused` before `run.started`). Each delivery that never settles stays undelivered: beyond 10,000 undelivered events further events are dropped for every listener, with one `warn` for the life of the process, and counted in `SchedulerSignals.droppedLifecycleEvents`. These deliveries are counted apart from the queue events, so a stalled broker costs a listener nothing.
- **Events are read-only.** Every listener gets the same frozen event; its `run` and `run.triggeredBy` are frozen too, and `error` is a frozen shallow copy: its top-level fields cannot change, but `error.data` (filled by the errors of emit-mode runs) is the same object that every listener and the queue events `ScheduleRunFailed`, `ScheduleRetrying`, `ScheduleDead` and `ScheduleErrorRegressed` carry. Copy `error.data` before you change or redact it.
