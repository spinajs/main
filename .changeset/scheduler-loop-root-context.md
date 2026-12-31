---
"@spinajs/scheduler": patch
---

The scheduler loop runs outside the request and the transaction in which `Scheduler` was first resolved, as it already did for the one that wakes it. It uses `inRootContext()` of `@spinajs/durable`.
