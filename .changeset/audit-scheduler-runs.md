---
"@spinajs/audit-scheduler": minor
---

`SchedulerAuditRunRecorder`, a `SchedulerLifecycleListener`, records run outcomes in the audit trail: one `scheduler.run.finished` event per run that ends (the schedule as the subject; the run id, the tenant of the instance, the trigger, the attempt, the status and reason, the duration, who triggered a manual run, the error's name, code and step) and one `scheduler.schedule.paused` event when a schedule is paused by its failures. `audit.scheduler.runs` selects the events (`started` and `retrying` can be added), the schedules (the audit package's own `audit.*` schedules are left out by default) and the end statuses. The actor of a run event is the unattended principal.
