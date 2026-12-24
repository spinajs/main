---
"@spinajs/scheduler": patch
---

`ScheduleRegistry` reads `queue.default`, `queue.routing` and `queue.connections` instead of the whole `queue` section with an empty fallback.
