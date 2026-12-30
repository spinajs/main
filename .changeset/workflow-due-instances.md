---
"@spinajs/workflow": patch
---

The queries for due instances moved from `WorkflowEngine` to an internal class. The protected methods `dueInstances()`, `signalledInstances()`, `signalledQuery()`, `warnMissingVersions()` and `entersTenants()` of the engine are gone. The engine claims the same instances in the same order.
