---
'@spinajs/scheduler-http': patch
---

`GET /scheduler/schedules/:name/events` subscribes before it opens the stream. A subscription the scheduler refuses (a schedule stream inside a tenant scope, `SchedulerScopeRefused`) is now answered with its error status (400) instead of a 200 stream that closes at once.
