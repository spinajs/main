---
"@spinajs/scheduler": patch
---

The `scheduler` configuration schema now fills every default (including `scheduler.http.runWaitTimeout` and a new, validated `scheduler.http.sse.heartbeat`); `SCHEDULER_DEFAULTS` and `resolveSchedulerConfig` are removed, the services read the validated section as is.
