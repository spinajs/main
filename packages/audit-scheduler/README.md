# `@spinajs/audit-scheduler`

Records the operator actions of `@spinajs/scheduler` in the audit trail (`@spinajs/audit`). Importing the package
registers `SchedulerAuditActionHook`, a `SchedulerActionHook`; `@spinajs/scheduler` itself depends on no audit package.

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

Full documentation: [`docs/audit-scheduler`](../../docs/audit-scheduler/README.md).
