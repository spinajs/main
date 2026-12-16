# `@spinajs/audit-workflow`

Records what happens to the instances and steps of `@spinajs/workflow` in the audit trail (`@spinajs/audit`).
Importing the package registers `WorkflowAuditRecorder`, a `WorkflowLifecycleListener`; `@spinajs/workflow` itself
depends on no audit package.

```ts
import '@spinajs/audit-workflow';

// config: audit: { trails: { workflow: { … } }, workflow: { trail: 'workflow' } }
```

- Every lifecycle event becomes an `action` event `workflow.<event type>` (`workflow.instance.started`,
  `workflow.step.finished`, `workflow.instance.finished`, …) with the instance as its subject and
  `data: { workflow, version, … }`.
- Started, signalled, cancel-requested and retry-requested are recorded with the caller as the actor; step events and
  the end of the instance with the unattended principal, the instance's trace id and its tenant.
- `audit.workflow.trail` names the trail and is required: without the section nothing is recorded.
  `audit.workflow.events`, `kinds` (default `step` and `emit`), `workflows` and `exclude` select what is recorded.
- A trail with `onFailure: 'reject'` never fails the workflow: the step has already committed.

Full documentation: [`docs/audit-workflow`](../../docs/audit-workflow/README.md).
