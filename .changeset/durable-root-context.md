---
"@spinajs/durable": minor
"@spinajs/queue": patch
"@spinajs/workflow": patch
---

`@spinajs/durable` exports `inRootContext(fn)`: it runs `fn` outside every request, trace and transaction, for the callback of a background loop. The ticks of `WorkflowWorker` and the purges of `DefaultJobRetentionService` now run in it, so they do not depend on where the service was first resolved. A `purgeJobs()` override or a workflow step that needs a request store or a tenant opens it itself.
