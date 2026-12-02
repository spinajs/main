# `@spinajs/audit-scheduler`

Records the operator actions and the run outcomes of `@spinajs/scheduler` in the audit trail (`@spinajs/audit`).
Importing the package registers `SchedulerAuditActionHook`, a `SchedulerActionHook`, and `SchedulerAuditRunRecorder`, a
`SchedulerLifecycleListener`; `@spinajs/scheduler` itself depends on no audit package.

```ts
import '@spinajs/audit-scheduler';

// config: audit: { trails: { scheduler: { … } }, scheduler: { trail: 'scheduler' } }
```

- Every action of `SchedulerService` (`run`, `cancel`, `retry`, `retry-failed`, `pause`, `resume`, `error-status`,
  `prune`) becomes an `action` event `scheduler.action.<action>` with the schedule as its subject and
  `data: { triggeredBy, request, result?, ms?, error? }`. The outcome is `ok`, `failed`, or `denied` for a `Forbidden`
  or an `AuthenticationFailed`.
- `audit.scheduler.trail` names the trail (default `default`); `audit.scheduler.actions` lists the recorded actions
  (default all of them).
- On a trail with `onFailure: 'reject'` an `attempt` event is written first, and an action whose attempt cannot be
  recorded does not run (`AuditWriteFailed`). On any other trail a store that is down never refuses an action.
- Every run that ends becomes an event `scheduler.run.finished` (`ok` for `succeeded` and `emitted`, else `failed`),
  and a schedule paused by its failures `scheduler.schedule.paused`, with the schedule as the subject and the
  unattended principal as the actor. `audit.scheduler.runs` selects the `events` (default `['finished', 'paused']`),
  the `schedules` (default `['*']`), the `exclude`d schedules (default `['audit.*']`) and the end `statuses`
  (default all).

Full documentation: [`docs/audit-scheduler`](../../docs/audit-scheduler/README.md).
