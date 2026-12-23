---
"@spinajs/scheduler-http": patch
"@spinajs/scheduler": patch
---

The scheduler controllers read `scheduler.http.sse.heartbeat` and `scheduler.http.runWaitTimeout` as the `scheduler` schema validated and defaulted them; `SCHEDULER_SSE_HEARTBEAT_MS` is removed from `@spinajs/scheduler`.
