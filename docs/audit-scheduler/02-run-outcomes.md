# Run outcomes

`SchedulerAuditRunRecorder` is a `SchedulerLifecycleListener` (see [Lifecycle listeners](../scheduler/README.md#lifecycle-listeners)). By default it writes one `action` event for every run that ends and one when a schedule is paused by its failures. `audit.scheduler.runs` adds the start and the retries of a run, and narrows the schedules and the end statuses.

## What is recorded

| Lifecycle event | `action` | `outcome` | Recorded by default |
| --- | --- | --- | --- |
| `run.finished` | `scheduler.run.finished` | `ok` for `succeeded` and `emitted`, else `failed` | yes |
| `schedule.paused` | `scheduler.schedule.paused` | `ok` | yes |
| `run.started` | `scheduler.run.started` | `attempt` | no |
| `run.retrying` | `scheduler.run.retrying` | `failed` | no |

A run ends once, whoever ends it: the executor, a timeout, a `cancel`, the reaper (an expired lease), the emit mirror, `runInline`, and an occurrence that is `skipped` or `misfired` without running. Each of these writes one `scheduler.run.finished` event. A run that is retried writes its `finished` event when its last attempt ends; `data.attempt` is that attempt.

## The event

```jsonc
// the 03:00 run of import-rates failed on its third attempt
{ "kind": "action", "action": "scheduler.run.finished", "outcome": "failed",
  "subject": { "type": "schedule", "id": "import-rates" },
  "actor": "<the unattended principal>", "at": "2026-12-01T03:00:41.007Z",
  "data": { "runId": "0f6c…", "tenant": null, "trigger": "schedule", "attempt": 3, "status": "dead",
            "scheduledAt": "2026-12-01T03:00:00.000Z", "startedAt": "2026-12-01T03:00:40.100Z",
            "durationMs": 907, "error": { "name": "HttpError", "code": 503, "step": "fetch" } } }

// import-rates was paused by pauseAfterFailures
{ "kind": "action", "action": "scheduler.schedule.paused", "outcome": "ok",
  "subject": { "type": "schedule", "id": "import-rates" },
  "data": { "tenant": null, "reason": "failures", "consecutiveFailures": 3 } }
```

| `data` field | Present | Meaning |
| --- | --- | --- |
| `runId`, `trigger`, `attempt` | always | the run, how it was started (`schedule`, `manual`, `retry`, `catch-up`), its attempt |
| `tenant` | always | the tenant of the run's schedule instance, `null` for the global one |
| `status` | `finished` | the end status |
| `reason` | when the run has one | why it was aborted, skipped or misfired (`cancelled`, `timeout`, `lease-expired`, …) |
| `triggeredBy` | a manual run or a retry | the `TriggeredBy` of whoever asked for it |
| `parentRunId` | a retry | the run it retries |
| `scheduledAt`, `startedAt` | when the run has them | ISO strings; a run that never started has no `startedAt` |
| `durationMs` | `finished`, when the run started | how long it ran |
| `nextAttemptAt` | `retrying` | ISO string |
| `error` | when the run failed | `{ name, code?, step? }` |

The subject is the schedule, as for the operator actions, so `of({ type: 'schedule', id })` lists a schedule's pauses, resumes, manual runs and run outcomes in one read. A name longer than 255 characters is replaced by its sha256 hex.

## The actor

The scheduler ran the job, so the actor of a run event is the unattended principal, whoever woke the loop or cancelled the run: the event is recorded in an empty request store. The person who asked for a manual run or a retry is in `data.triggeredBy`; the request itself is the `scheduler.action.run` or `scheduler.action.retry` event, whose actor is that person.

```jsonc
// user 7 calls runNow; the run ends 40 s later in the scheduler loop
{ "action": "scheduler.action.run",   "actor": "user:7", … }
{ "action": "scheduler.run.finished", "actor": "<unattended>", "data": { "triggeredBy": { "kind": "user", "id": "7" }, … } }
```

`byActor('user:7')` therefore lists what the user asked for, not the outcomes of those runs. A registered `AuditContext` still decides the actor, as everywhere in `@spinajs/audit`.

## The error

`data.error` holds the error's `name`, and its `code` and `step` when it has them. The message is not recorded: it can quote the data the task worked on, and a trail may be sealed and kept for years. The message stays in the run row (`__scheduler_run.Error`) until the scheduler's retention removes it (30 days by default).

## Configuration

```ts
audit: {
  scheduler: {
    trail: 'scheduler',
    runs: {
      events: ['finished', 'paused'],   // also 'started', 'retrying'; [] records none
      schedules: ['*'],                 // names or prefixes ending in '*'
      exclude: ['audit.*'],             // names or prefixes ending in '*'; wins over schedules
      // statuses: ['failed', 'dead'],  // the end statuses of a finished event; unset: every status
    },
  },
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `audit.scheduler.runs.events` | `['finished', 'paused']` | The lifecycle events recorded: `started`, `retrying`, `finished`, `paused`. An empty list records none. |
| `audit.scheduler.runs.schedules` | `['*']` | The schedules recorded: a name, or a prefix ending in `*` (`billing.*`). |
| `audit.scheduler.runs.exclude` | `['audit.*']` | The schedules never recorded, in the same form. It wins over `schedules`. |
| `audit.scheduler.runs.statuses` | every status | The end statuses a `finished` event is recorded for (`succeeded`, `failed`, `dead`, `aborted`, `emitted`, `skipped`, `misfired`). Other events are not filtered by status. |

`audit.*` is left out by default because those are the audit package's own maintenance schedules (`audit.ship` every 10 s, `audit.seal` every 60 s, `audit.retention`): each of their runs would add an event to the trail they ship and seal, about 10,000 a day. The scheduler's own `scheduler-retention` is recorded. Set `exclude: []` to record every schedule.

The section is read on every event, so a changed configuration applies to the next one. An unknown key under `runs`, an unknown event or an unknown status fails the boot.

## Failures of the trail

- The event is written after the run ended and never changes it: the listener is not awaited by the run.
- **A `continue` trail** (the default): the event is buffered and written later; an event the store cannot take is reported by the audit service on its `audit-pipeline` logger.
- **A `reject` trail**: the event is written at once, confirmed, with `onFailure: 'continue'`: a run that ended is never refused by its record, and a write that fails is reported the same way.
- **A misconfigured trail**: an unknown trail name makes every recorded event fail with `AuditConfigError`; the scheduler logs it at `warn` (`scheduler: SchedulerAuditRunRecorder failed on a run.finished event`).
- Beyond 10,000 undelivered lifecycle events the scheduler drops new ones for every listener and counts them in `SchedulerSignals.droppedLifecycleEvents`.

## Reading the trail

```ts
import { audit } from '@spinajs/audit';
import { UNATTENDED, principalKey } from '@spinajs/principal';

// a schedule's history: operator actions and run outcomes, newest first
await audit().trail('scheduler').of({ type: 'schedule', id: 'import-rates' }, { order: 'desc', limit: 50 });
// what the scheduler itself did
await audit().trail('scheduler').byActor(principalKey(UNATTENDED), { actions: ['scheduler.run.finished'] });
// everything after the last event a consumer has seen
await audit().trail('scheduler').since(lastSeq);
```

## Limits

- No `scheduler.run.started` event by default: a run's start time is in `data.startedAt` of its `finished` event, and a run that never ends is ended by the reaper, which records it.
- No trace id: the run's trace is on `__scheduler_run_attempt.TraceParent`.
- The `tenant` column of an event is not stamped (no `AuditContext` answers a tenant); the tenant of the run's instance is in `data.tenant`.
- A process that dies between writing the run row and recording the event loses that event: the run row is the scheduler's record, the trail is told after it.
- An event's `at` is when it was recorded; the run's own times are in `data`.
- `seq` and `at` give the order the events were recorded in, which can differ from the order they happened: while an earlier lifecycle listener is slow, or on a `reject` trail, where each event is written on its own, `schedule.paused` can be recorded before the `run.finished` that caused it. `data.startedAt` and `durationMs` place a run in time; a `paused` event carries no time of its own.
