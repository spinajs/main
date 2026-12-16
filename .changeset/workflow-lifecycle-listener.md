---
"@spinajs/workflow": minor
---

New port `WorkflowLifecycleListener`: listeners registered with `@Injectable(WorkflowLifecycleListener)` are told `instance.started`, `instance.signalled`, `instance.cancel-requested`, `instance.retry-requested`, `step.finished`, `step.compensated` and `instance.finished` (terminal statuses only). Events are told after their write committed, at most once; the `instance.*` requests in the caller's async context, step and finish events in the activation's. A listener that throws is logged and changes nothing.
