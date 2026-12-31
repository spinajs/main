---
"@spinajs/workflow": minor
---

`@spinajs/workflow` exports only what an application uses, replaces or catches: the decorator and the `ctx` types, the service, the engine, the worker and the registry, the ports (`SignalAuthorizer`, `WorkflowTenancy`, `WorkflowLifecycleListener`), the errors, the models with their migrations and the configuration schema.

Internal names are gone from the entry point, among them `ActivationContext`, `InstanceStore`, `Journal`, `Lineage`, `workflowDriver()`, `scopedWorkflowDriver()`, `resolveWorkflowConfig()`, `normalizeRetry()`, `jsonColumn()`, `Int8()`, `LeaseLostError` and `TERMINAL_STATUSES`. None of them was documented.

What to do: nothing, unless you imported one of these names from a 4.0 pre-release.
