# Keep an audit history of how scheduled runs ended

The scheduler keeps its run rows for 30 days by default. When you must prove months later that the nightly billing run succeeded, or show when it failed and paused itself, record the run outcomes in an audit trail. `@spinajs/audit-scheduler` writes one event for every run that ends and for every schedule paused by its failures, next to the operator actions on the same schedule.

## When to use

- Compliance asks for a record of every run of the billing and payroll jobs, kept for years.
- An incident review needs one timeline per schedule: the failed runs, the retries, the pause, who resumed it and who started the rerun.
- A SIEM or data warehouse takes job outcomes from the trail.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm`, `@spinajs/scheduler`, `@spinajs/audit-scheduler`; for the actor key, `@spinajs/principal`
- The imports, the trail and its table from [Record who ran, paused or cancelled a job](01-record-operator-actions.md), steps 1 to 3

## Steps

1. Choose what is recorded under `audit.scheduler.runs`. By default every run end (`finished`) and every pause by failures (`paused`) of every schedule is recorded, except the audit package's own `audit.*` schedules. This configuration adds the retries and keeps only the billing and payroll schedules:

```ts sample
const config = {
  audit: {
    trails: {
      scheduler: { retentionDays: 2555 },
    },
    scheduler: {
      trail: 'scheduler',
      runs: {
        events: ['finished', 'paused', 'retrying'],
        schedules: ['billing.*', 'payroll.*'],
      },
    },
  },
};

export default config;
```

2. Write the job as usual. Its retries and `pauseAfterFailures` produce the `retrying` and `paused` events; the task needs no audit code.

```ts sample
import { RunContext, Schedule, ScheduledTask } from '@spinajs/scheduler';

@Schedule('billing.close-day', {
  cron: '0 2 * * *',
  timezone: 'Europe/Warsaw',
  retry: { attempts: 3, delay: '5m' },
  pauseAfterFailures: 3,
})
export class CloseBillingDay extends ScheduledTask {
  public async execute(ctx: RunContext) {
    return ctx.step('close', async () => ({ invoices: 0 }));
  }
}
```

3. Read the outcomes. The subject of a run event is the schedule, as for the operator actions, so one `of()` returns the schedule's whole timeline. `AuditQuery` has no outcome filter: filter `outcome` on the result.

```ts sample
import { audit } from '@spinajs/audit';
import { UNATTENDED, principalKey } from '@spinajs/principal';

export async function timeline(schedule: string, from: Date, to: Date) {
  const events = await audit().trail('scheduler').of({ type: 'schedule', id: schedule }, { from, to, order: 'asc', limit: 1000 });
  return events.map((e) => `${e.at.toISOString()} ${e.actor} ${e.action} ${e.outcome}`);
}

export async function failedRuns(schedule: string, from: Date) {
  const ends = await audit().trail('scheduler').of({ type: 'schedule', id: schedule }, { actions: ['scheduler.run.finished'], from, order: 'desc', limit: 500 });
  return ends
    .filter((e) => e.outcome === 'failed')
    .map((e) => ({ runId: e.data.runId, status: e.data.status, attempt: e.data.attempt, error: e.data.error, startedAt: e.data.startedAt }));
}

export async function whatTheSchedulerDid(from: Date) {
  return audit().trail('scheduler').byActor(principalKey(UNATTENDED), { actions: ['scheduler.run.finished', 'scheduler.schedule.paused'], from });
}
```

A run that failed on its last attempt is recorded like this:

```jsonc
{ "kind": "action", "action": "scheduler.run.finished", "outcome": "failed",
  "subject": { "type": "schedule", "id": "billing.close-day" },
  "actor": "unattended:unattended",
  "data": { "runId": "0f6c…", "tenant": null, "trigger": "schedule", "attempt": 3, "status": "dead",
            "scheduledAt": "2026-12-01T01:00:00.000Z", "startedAt": "2026-12-01T01:10:02.310Z",
            "durationMs": 907, "error": { "name": "HttpError", "code": 503, "step": "close" } } }
```

## How it works

```mermaid
sequenceDiagram
  participant Run as Scheduler run
  participant Rec as SchedulerAuditRunRecorder
  participant Audit as AuditService
  participant Trail as trail scheduler
  Run->>Run: write the run row
  Run-)Rec: run.finished (not awaited)
  Rec->>Rec: match runs.events, schedules, exclude, statuses
  Rec->>Audit: record in an empty request store
  Audit->>Trail: deferred write, actor unattended
```

1. `SchedulerAuditRunRecorder` is a `SchedulerLifecycleListener`. The scheduler tells it about `run.started`, `run.retrying`, `run.finished` and `schedule.paused` after it stored them; the run never waits for it.
2. It checks `audit.scheduler.runs` on every event, so a configuration change applies to the next one.
3. It records in an empty request store: the actor is the unattended principal, whoever woke the scheduler loop. The person who asked for a manual run or a retry is in `data.triggeredBy`; their request is the `scheduler.action.run` or `scheduler.action.retry` event.
4. `outcome` is `ok` for the end statuses `succeeded` and `emitted`, else `failed`. `data.error` holds the error's `name`, `code` and `step`, never its message: the message can quote the data the task worked on.

Every field, the failure rules and the limits: [Run outcomes](../02-run-outcomes.md).

## Variations

- **Failures only.** `statuses` filters `finished` events by end status; `paused` and `retrying` events are not filtered by it.

```ts sample
const config = {
  audit: {
    scheduler: {
      trail: 'scheduler',
      runs: { statuses: ['failed', 'dead', 'aborted', 'misfired'] },
    },
  },
};

export default config;
```

- **Record starts too.** Add `'started'` to `events` for long jobs whose start must be on record before they end (`outcome: 'attempt'`). Without it, the start time is in `data.startedAt` of the `finished` event.
- **Leave out one noisy schedule.** `exclude: ['audit.*', 'cache.warm-up']` keeps the default exclusion and adds one. `exclude` wins over `schedules`.
- **Feed another system.** Page through the trail with `since(seq)` and keep the last `seq` you handled: [Reading the trail](../../audit/02-reading-the-trail.md).
- **Assert outcomes in tests.** Point the trail at `MemoryAuditStore` from `@spinajs/audit/testing`, drive the runs (for timing, see [Test a schedule with a fake clock](../../scheduler/recipes/08-test-with-a-fake-clock.md)), then flush and read the store:

```ts sample
import { audit } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';

export const testAuditConfig = {
  audit: {
    trails: { scheduler: { store: 'MemoryAuditStore' } },
    scheduler: { trail: 'scheduler' },
  },
};

export async function recordedRunEnds(schedule: string) {
  await audit().flush();
  return MemoryAuditStore.events('scheduler').filter((e) => e.action === 'scheduler.run.finished' && e.subject?.id === schedule);
}
```

## Pitfalls

- **Keep `audit.*` excluded.** The audit maintenance schedules (`audit.ship` every 10 s, `audit.seal` every 60 s, `audit.retention`) would add about 10,000 events a day to the trail they ship and seal. Setting `exclude` replaces the default list, so keep `'audit.*'` in it.
- **`byActor('user:7')` does not list that user's runs.** Run events have the unattended actor; look for the user in `data.triggeredBy`, or read their `scheduler.action.*` events.
- **`seq` order is not always the order of events.** `schedule.paused` can be recorded before the `run.finished` that caused it. Order a run by `data.startedAt` and `data.durationMs`.
- **The error message is not in the trail.** It stays in the run row until the scheduler's retention removes it: read it with `SchedulerService.getRun(id)` while it is there ([Inspect, cancel, retry and pause runs](../../scheduler/recipes/05-operate-runs.md)).
- **An event can be lost.** A process that dies between storing the run and recording the event loses it, and beyond 10,000 undelivered lifecycle events the scheduler drops new ones (`SchedulerSignals.droppedLifecycleEvents`). The run row is the scheduler's own record.

## See also

- [Run outcomes](../02-run-outcomes.md)
- [Lifecycle listeners](../../scheduler/README.md#lifecycle-listeners)
- [Get alerted when a schedule keeps failing](../../scheduler/recipes/07-alert-on-failures.md)
- [Record who ran, paused or cancelled a job](01-record-operator-actions.md)
- [Trails and guarantees](../../audit/01-trails-and-guarantees.md)
