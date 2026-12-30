---
"@spinajs/workflow": patch
---

One activation of a workflow instance runs in an internal class, no longer in `WorkflowEngine`. The engine keeps the free slots, the claims, `tick()` and `stop()`; its protected methods (`activate()`, `runPass()`, `compensation()`, `finish()`, `decide()` and the others) and properties (`Registry`, `Faults`, `Lifecycle`, `Tenancy`, `outboxReady`) for an activation are gone. Instances run, park and end as before.
