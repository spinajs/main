---
"@spinajs/scheduler": minor
---

`SchedulerLifecycleListener`: a port told when a run starts (`run.started`), is about to be retried (`run.retrying`), ends (`run.finished`, with its status, duration and error) and when a schedule is paused by its failures (`schedule.paused`). Every run end is told, whoever ended it; each run event carries a frozen `ScheduleRunSnapshot` with the tenant of the run's instance and who triggered it. Listeners are told after the fact and are never awaited by the run. `SchedulerSignals.pausedByFailures` takes the instance's tenant as an optional third argument. None is registered by default.
