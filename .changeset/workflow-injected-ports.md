---
"@spinajs/workflow": patch
---

The engine, the worker and `DefaultWorkflowService` inject `WorkflowTenancy`, `SignalAuthorizer`, the lifecycle listeners and the queue instead of asking the root container. A port registered after they were built still applies.

An engine registered in a child container (`child.register(WorkflowEngine).asSelf()`) now uses the tenancy and the authorizer of that container, and resolves the workflow classes from it. It still tells the lifecycle listeners of the root container. Only a child made with `isolateSingletons` tells its own.

The protected methods `tenancy()` and `registry()` of `DefaultWorkflowService` are replaced by the properties `Tenancy` and `Registry`.
