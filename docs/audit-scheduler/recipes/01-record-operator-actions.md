# Record who ran, paused or cancelled a job

Operators start runs by hand, pause schedules, cancel and retry runs, from an admin page, the HTTP API or the `spinajs scheduler:*` commands. Import `@spinajs/audit-scheduler` and each of these actions becomes one audit event: who asked, what for, what was done, the outcome and how long it took. Refused and failed actions are recorded too.

## When to use

- An auditor asks who paused the billing job last Friday, and from where.
- An admin page shows the history of one schedule: every manual run, pause and resume.
- Some actions must be refused (outside a change window, by the wrong role), and each refusal must leave a record.

## What you need

- Packages: `@spinajs/audit`, `@spinajs/audit-orm` (the table store), `@spinajs/scheduler`, `@spinajs/audit-scheduler`
- The ORM booted with the scheduler migrations applied: [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- Trails and their options: [Trails and guarantees](../../audit/01-trails-and-guarantees.md)

## Steps

1. Import the packages once, in the entry file of the app. The import registers `SchedulerAuditActionHook`, a `SchedulerActionHook` that wraps every action of `SchedulerService`.

```ts sample
import '@spinajs/audit-orm';
import '@spinajs/audit-scheduler';
```

2. Give the scheduler its own trail and point `audit.scheduler.trail` at it. Without `trail` the events go to the `default` trail (table `audit_event`). `data.request.params` holds what a caller passed to `runNow` or `retry`, so mask it when tasks take personal data.

```ts sample
const config = {
  audit: {
    trails: {
      scheduler: { retentionDays: 730, mask: ['data.request.params'] },
    },
    scheduler: {
      trail: 'scheduler',
    },
  },
};

export default config;
```

3. Create the trail's table. A trail named `scheduler` without a `table` option writes to `audit_scheduler`, and only `audit_event` is migrated by the package.

```ts sample
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { Migration } from '@spinajs/orm';

@Migration('default')
export class AuditScheduler_2026_12_13_00_00_00 extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_scheduler';
  }
}
```

4. Act through `SchedulerService` as usual. Nothing in the calling code changes: the hook records the action whether it comes from this code, `@spinajs/scheduler-http` or the CLI.

```ts sample
import { DI } from '@spinajs/di';
import { SchedulerService } from '@spinajs/scheduler';
import type { TriggeredBy } from '@spinajs/scheduler';

export async function holdBilling(operator: TriggeredBy): Promise<void> {
  const scheduler = await DI.resolve(SchedulerService);
  // one event: scheduler.action.pause, subject { type: 'schedule', id: 'billing.close-day' }
  await scheduler.pause('billing.close-day', { triggeredBy: operator, hard: true });
}

export async function rerunBilling(operator: TriggeredBy, day: string): Promise<string> {
  const scheduler = await DI.resolve(SchedulerService);
  // one event: scheduler.action.run, with data.request.params masked by the trail
  const { runId } = await scheduler.runNow('billing.close-day', { triggeredBy: operator, params: { day } });
  return runId;
}
```

5. Read the trail. The subject of every event is the schedule, so `of()` gives its history; `byActor()` gives what one person did.

```ts sample
import { audit } from '@spinajs/audit';

export async function scheduleHistory(schedule: string) {
  const events = await audit().trail('scheduler').of({ type: 'schedule', id: schedule }, { order: 'desc', limit: 50 });
  return events.map((e) => ({ at: e.at, who: e.actor, what: e.action, outcome: e.outcome, request: e.data.request }));
}

export async function pausesAndRunsBy(actor: string, since: Date) {
  return audit().trail('scheduler').byActor(actor, {
    actions: ['scheduler.action.pause', 'scheduler.action.resume', 'scheduler.action.run'],
    from: since,
    order: 'desc',
  });
}
```

`actor` is a principal key such as `user:7`. One recorded pause looks like this:

```jsonc
{ "kind": "action", "action": "scheduler.action.pause", "outcome": "ok",
  "subject": { "type": "schedule", "id": "billing.close-day" },
  "actor": "user:7", "origin": "203.0.113.7",
  "data": { "triggeredBy": { "kind": "user", "id": "7", "name": "anna" },
            "request": { "schedule": "billing.close-day", "hard": true }, "result": { "tenant": null }, "ms": 12 } }
```

## How it works

1. `SchedulerService` runs each action inside the chain of registered `SchedulerActionHook`s, lowest `order` outermost. The recorder sits at `SCHEDULER_AUDIT_HOOK_ORDER` (`-75`), outside application hooks of the default order `0`.
2. The recorder skips actions not listed in `audit.scheduler.actions`. For the others it takes a JSON copy of the request, calls `next()`, and writes one event when the action has ended: `ok`, `denied` for `Forbidden` or `AuthenticationFailed`, else `failed`, with the error's name in `data.error`.
3. The audit service stamps `actor`, `origin` and `traceId` from the caller's request store: over HTTP, the signed-in principal. A `spinajs scheduler:*` command has none, so its actor is the unattended principal and the OS user is in `data.triggeredBy.name`.
4. On the default `continue` trail the event is deferred: a store that is down never refuses an action, and lost events are logged on `audit-pipeline`.

The full event, every action's `request` and `result`, and the failure rules: [Operator actions](../01-operator-actions.md).

## Variations

- **Refuse actions and record the refusal.** An application `SchedulerActionHook` runs inside the recorder, so its `Forbidden` is recorded as `denied` and the caller gets the same error.

```ts sample
import { Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { SchedulerActionHook } from '@spinajs/scheduler';
import type { SchedulerActionDetails, SchedulerActionInfo } from '@spinajs/scheduler';

@Injectable(SchedulerActionHook)
export class BillingChangeWindow extends SchedulerActionHook {
  public async aroundAction(info: SchedulerActionInfo, next: () => Promise<SchedulerActionDetails>): Promise<SchedulerActionDetails> {
    const schedule = info.request.schedule;
    const hour = new Date().getUTCHours();
    if (typeof schedule === 'string' && schedule.startsWith('billing.') && (hour < 8 || hour >= 18)) {
      throw new Forbidden(`billing schedules can be changed between 08:00 and 18:00 UTC only`);
    }
    return next();
  }
}
```

- **No action without its record.** Set `onFailure: 'reject'` on the trail. The recorder then writes and confirms an `attempt` event before the action runs; when that write fails, the action does not run and the caller gets `AuditWriteFailed`. The outcome event after the action never changes what the caller is told.

```ts sample
const config = {
  audit: {
    trails: { scheduler: { onFailure: 'reject', retentionDays: 730 } },
    scheduler: { trail: 'scheduler' },
  },
};

export default config;
```

- **Record fewer actions.** `audit.scheduler.actions` lists the recorded ones: `['run', 'pause', 'resume', 'cancel']` leaves out `retry`, `retry-failed`, `error-status` and `prune`. An empty list records none. The section is read on every action, so a change applies to the next one.
- **A tamper-evident trail.** `integrity: 'sealed'` on the trail chains its events into seals that `spinajs audit:verify` checks: [Integrity and verification](../../audit/07-integrity-and-verification.md).

## Pitfalls

- **A trail without its table fails every recorded action.** A missing table loses events on a `continue` trail and refuses actions on a `reject` trail. An unknown trail name, or a store that is not registered (no `@spinajs/audit-orm` import), fails each recorded action with `AuditConfigError` before it runs.
- **A hook further out is not seen.** A hook with an `order` below `-75` that refuses an action stops it before the recorder: nothing is recorded. Keep refusing hooks at the default order.
- **`runNow` with `wait` is recorded when the run is queued**, not when it ends. How the run ended is a run event: [Keep a history of how scheduled runs ended](02-record-run-outcomes.md).
- **The `tenant` column stays empty.** The tenant of the addressed instance is in `data.result.tenant` (`null` for a global schedule).
- **`runInline` is not an operator action** and is not recorded here; its run's end is recorded as a run event.

## See also

- [Operator actions](../01-operator-actions.md)
- [Action hooks](../../scheduler/README.md#action-hooks)
- [Inspect, cancel, retry and pause runs](../../scheduler/recipes/05-operate-runs.md)
- [Reading the trail](../../audit/02-reading-the-trail.md)
- [Keep a history of how scheduled runs ended](02-record-run-outcomes.md)
