---
"@spinajs/audit-scheduler": minor
---

New package `@spinajs/audit-scheduler`. `SchedulerAuditActionHook`, a `SchedulerActionHook`, records every operator action of the scheduler service (`run`, `cancel`, `retry`, `retry-failed`, `pause`, `resume`, `error-status`, `prune`) as an `action` event of the audit trail named by `audit.scheduler.trail`: who asked, what for, what was done, the outcome (`ok`, `failed`, `denied`) and the duration, with the schedule as the subject. On a trail with `onFailure: 'reject'` an `attempt` event is written first and an action that cannot be recorded does not run. `import '@spinajs/audit-scheduler'` registers it.
