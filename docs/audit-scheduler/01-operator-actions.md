# Operator actions

`SchedulerAuditActionHook` is a `SchedulerActionHook` (see [Action hooks](../scheduler/README.md#action-hooks)). It wraps every operator action of `SchedulerService`, so whatever the caller is (`@spinajs/scheduler-http`, the `spinajs scheduler:*` commands, application code), each action listed in `audit.scheduler.actions` becomes one `action` event: who asked, what for, what was done, the outcome and how long it took. A failed or refused action is recorded too.

## What is recorded

| Method | `action` | `data.request` | `data.result` |
| --- | --- | --- | --- |
| `runNow(name, o)` | `scheduler.action.run` | `{ schedule, force, params }` (`params` is `null` when none was given) | `{ runId, forced, tenant }` |
| `cancel(runId, ctx)` | `scheduler.action.cancel` | `{ runId }` | `{ schedule, tenant, status }`, the status before the cancel |
| `retry(runId, o)` | `scheduler.action.retry` | `{ runId, fromStep, resume, params }` (`null` when not given) | `{ schedule, tenant, retryRunId, resumed }` |
| `retryFailed(name, since, ctx)` | `scheduler.action.retry-failed` | `{ schedule, since }`, `since` as an ISO string for a valid `Date`, else as text | `{ count, runIds, tenant }`, the first 100 ids |
| `pause(name, o)` | `scheduler.action.pause` | `{ schedule, hard }` | `{ tenant }` |
| `resume(name, ctx)` | `scheduler.action.resume` | `{ schedule }` | `{ resumed, tenant }`: a pause was cleared |
| `setErrorStatus(fingerprint, status, ctx)` | `scheduler.action.error-status` | `{ fingerprint, status }` | `{ schedule }` |
| `prune(ctx)` | `scheduler.action.prune` | `{}` | `{ orphanedSchedules, runs, logs, errors }` |

The event is written when the action has ended: the checks of the action (`ScheduleNotFound`, `RunConflict`, `SchedulePaused`, `InvalidRunParams`, …) run inside the hook, so a refused action is seen. `runNow` with `wait` is recorded when the run is queued, not when it ends.

## The event

```jsonc
// POST /scheduler/schedules/close-day/pause by user 7
{ "kind": "action", "action": "scheduler.action.pause", "outcome": "ok",
  "subject": { "type": "schedule", "id": "close-day" },
  "actor": "user:7", "origin": "203.0.113.7", "traceId": "4bf9…", "at": "2026-12-01T09:14:03.120Z",
  "data": { "triggeredBy": { "kind": "user", "id": "7", "name": "anna" },
            "request": { "schedule": "close-day", "hard": false }, "result": { "tenant": "acme" }, "ms": 12 } }
```

- `subject` is the schedule: `request.schedule`, else `result.schedule` (`cancel`, `retry`, `error-status`), else none (`prune`; the `attempt` event of `cancel`, `retry` and `error-status` on a `reject` trail, written before the action found the schedule; a `cancel` or `retry` that failed before it found the run). A name longer than 255 characters is replaced by its sha256 hex; `data.request.schedule` keeps the name.
- `data.request` is a JSON copy taken when the action was asked: a caller that changes its `params` object afterwards does not change the record. A bigint is recorded as its digits. A request JSON cannot copy (a cycle) goes to the audit service as it is, which cannot write it: on a `continue` trail the event is lost and logged, on a `reject` trail the attempt cannot be recorded and the action is refused.
- `data.triggeredBy` is the `TriggeredBy` the caller passed; `data.ms` the duration of the action in milliseconds; `data.result` is present only when the action succeeded; `data.error` is the name of the error it failed with.

## The actor

The audit service stamps `actor`, `onBehalfOf`, `traceId` and `origin` from the request store of the caller: over HTTP the signed-in principal of the request. A `spinajs scheduler:*` command has no signed-in principal: its actor is the unattended principal, and the OS user is in `data.triggeredBy.name` (`{ kind: 'system', id: 'cli', name: <OS user> }`). The actor is never rebuilt from `triggeredBy`.

## Outcomes

| Outcome | When |
| --- | --- |
| `ok` | the action succeeded |
| `denied` | it failed with `Forbidden` or `AuthenticationFailed` (`@spinajs/exceptions`), for example from a hook that refused it |
| `failed` | it failed with any other error |
| `attempt` | the event written before the action on a reject trail (below) |

The recorder runs at order `SCHEDULER_AUDIT_HOOK_ORDER` (`-75`): inside a tenant hook (`-100`) and outside every hook of the default order `0`, so an action refused by an application hook is recorded as `denied`. A hook further out (an order below `-75`) that refuses the action is not seen by the recorder, and the action is not recorded. It judges the outcome by whether its `next()` resolved or rejected. A hook further in cannot hide a failure from it: when that hook catches the action's error and resolves, the recorder's `next()` still rejects with the action's error, and the event says `failed`; the caller gets the same error. A hook that throws an error of its own instead (`Forbidden`, for example) is recorded with that error.

## Failures of the trail

- **A `continue` trail** (the default): one outcome event, written with the trail's own mode (deferred, buffered and written later). A store that is down never refuses an action; the audit service logs the events it lost.
- **A `reject` trail**: an `attempt` event is written and confirmed before the action runs. When that write fails, the action does not run and the caller gets `AuditWriteFailed`. `@spinajs/scheduler-http` answers it with 500: it adds no mapping for it, `errorCodeFor` (`packages/scheduler/src/contract.ts`) gives `'error'` for it, and the CLI exits with 1. After the action, the outcome event is written confirmed with `onFailure: 'continue'`: the action already happened, so a write that fails then never changes what the caller is told; when the audit service rejects even that write, the recorder logs it on the logger `audit-scheduler`.
- **A misconfigured trail**: an unknown trail name, or a trail whose store is not registered, fails every recorded action with `AuditConfigError` before the action runs. The built-in trail `default` writes into `audit_event` through `TableAuditStore`, which needs `@spinajs/audit-orm`.

## Masking

`data.request.params` of `run` and `retry` is what the caller passed to the task and may hold personal data. List the paths in the trail's `mask`, `hash` or `omit`:

```ts
audit: { trails: { scheduler: { mask: ['data.request.params'] } } }
```

## The log line stays

The scheduler still writes `scheduler audit: <action> by <kind>:<id>` at `info` for every action that succeeded, with or without this package. A log filter on it keeps working.

## Limits

- The `tenant` column of an event is not stamped: no `AuditContext` on `v4` answers a tenant. The tenant of the instance an action addressed is in `data.result.tenant` (`null` for a global schedule) for `run`, `cancel`, `retry`, `retry-failed`, `pause` and `resume`.
- `runInline` is not an operator action and is not recorded here.
- `retry-failed` lists at most 100 run ids in `data.result.runIds`; `data.result.count` is the full count.
- An `AuditConfigError` from a misconfigured trail is an `InvalidArgument`, which `@spinajs/http` answers with 400 although `errorCodeFor` gives `'error'` for it.
