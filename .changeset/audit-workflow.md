---
"@spinajs/audit-workflow": minor
---

New package `@spinajs/audit-workflow`. `WorkflowAuditRecorder`, a `WorkflowLifecycleListener`, records the lifecycle events of `@spinajs/workflow` (instance started, signalled, cancel requested, retry requested, step finished, compensation finished, instance finished) as `action` events `workflow.<event type>` of the trail named by `audit.workflow.trail`, with the instance as the subject. Caller events carry the caller as the actor; step and finish events the unattended principal, the instance's trace id and its tenant. `audit.workflow.events`, `kinds` (the step kinds of `step.finished`, default `step` and `emit`: markers such as `ctx.now()`, sleeps and waits are left out), `workflows` and `exclude` select what is recorded; without an `audit.workflow` section nothing is. `import '@spinajs/audit-workflow'` registers it.
