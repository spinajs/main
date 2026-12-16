# `@spinajs/audit-workflow`

Records what happens to workflow instances and their steps in the audit trail (`@spinajs/audit`). `@spinajs/workflow`
imports no audit package: it tells its `WorkflowLifecycleListener`s (see
[Lifecycle listeners](../workflow/06-lifecycle-listeners.md)), and this package registers one that records them. It is
the only package that depends on both.

## Quick start

```ts
import '@spinajs/audit-orm';       // the table store of the trail
import '@spinajs/audit-workflow';  // records workflow instances and steps
```

```ts
// config/audit.ts
export default {
  audit: {
    trails: {
      // its table `audit_workflow` needs a migration: a subclass of AuditTrailTableMigration
      workflow: { retentionDays: 730 },
    },
    workflow: {
      trail: 'workflow',
      // optional, shown with their defaults:
      // events: ['instance.started', 'instance.signalled', 'instance.cancel-requested', 'instance.retry-requested',
      //          'step.finished', 'step.compensated', 'instance.finished'],
      // kinds: ['step', 'emit'],
      // workflows: ['*'],
      // exclude: [],
    },
  },
};
```

```ts
import { audit } from '@spinajs/audit';

// everything that happened to one instance, in order
await audit().trail('workflow').of({ type: 'workflow', id: instanceId });
```

The import registers `WorkflowAuditRecorder`. Without an `audit.workflow` section nothing is recorded.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `audit.workflow.trail` | required | The trail the events are recorded in (`audit.trails.<name>`). Naming it turns recording on. |
| `audit.workflow.events` | every event | The lifecycle events that are recorded; an empty list records none. |
| `audit.workflow.kinds` | `['step', 'emit']` | The step kinds whose `step.finished` is recorded: `step`, `emit`, `sleep`, `wait`, `marker`. The markers `ctx.now()`, `ctx.uuid()` and `ctx.random()`, sleeps and waits are left out unless listed. |
| `audit.workflow.workflows` | `['*']` | The workflows whose events are recorded: names or prefixes ending in `*`. |
| `audit.workflow.exclude` | `[]` | The workflows whose events are never recorded; it wins over `workflows`. |

`trail` has no default: the configuration gives a section that is not set an empty object, so a default would record in
every app that imports the package. A section without `trail`, or with an unknown key, fails the boot. The section is read
on every event, so a changed configuration applies to the next one.

## The event

Each lifecycle event becomes an `action` event `workflow.<event type>` with the instance as its subject:

| Field | Value |
| --- | --- |
| `action` | `workflow.instance.started`, `workflow.instance.signalled`, `workflow.instance.cancel-requested`, `workflow.instance.retry-requested`, `workflow.step.finished`, `workflow.step.compensated`, `workflow.instance.finished` |
| `subject` | `{ type: 'workflow', id: <instance id> }` |
| `outcome` | `failed` for a failed step or compensation, and for an instance that ended `failed` or `compensated`; otherwise `ok` |
| `data` | `workflow`, `version`, and per event: `signal` (signalled); `step`, `kind`, `status`, `attempt`, `durationMs`, `error: { name, step? }` (step finished); `step`, `status` (compensated); `status`, `reason` (instance finished) |

A failed step's error is recorded by its name and its `step` (the failed step itself, as in `data.step`),
never its message, stack or details: a message can quote the data the step worked on, a trail is kept and may be sealed for
years, and these events carry no data subject that erasure could find them by. The full error stays in the step's
`__workflow_step` row. `@spinajs/audit-scheduler` records a failed run's error the same way.

An instance's `reason` is recorded only when the engine wrote it (`WORKFLOW_ENGINE_REASONS` of `@spinajs/workflow`:
`fail`, `timeout`, `non-determinism`, `error`, `compensation-failed`, `cancelled`). The text a caller gave
`WorkflowService.cancel(id, reason)` is recorded as `cancelled`, for the same reason as an error's message; it stays in the
instance row.

A `cancelled` instance is `ok`: it did what was asked of it.

## Actor, tenant and trace

- `instance.started`, `instance.signalled`, `instance.cancel-requested` and `instance.retry-requested` are recorded in
  the caller's request: the actor is whoever called `WorkflowService`, with its tenant and trace.
- Step events and `instance.finished` run later on a worker. They are recorded with the unattended principal as the
  actor, the instance's trace id (from its stored `TraceParent`) and the tenant the activation entered (with
  `@spinajs/tenancy/workflow` loaded, the instance's tenant). "Who started it" is the `workflow.instance.started`
  event of the same subject.

On a tenant-scoped table store, an event is visible only inside its tenant. A signal, cancel or retry sent from
`runAcrossTenants` is recorded with the caller's scope, tenant `'*'`, not the instance's tenant, as every audit
recorder records the actor's scope; that tenant's own trail does not show it.

## Failures and limits

- On a trail with `onFailure: 'reject'` the event is written `confirmed` with `onFailure: 'continue'`: the step or the
  instance has already committed, so a store that is down never fails the workflow.
- Events are told after their commit and at most once: a crash between the commit and the recorder loses the event.
- The activation waits for the recorder, but not for long: on a trail that is not `reject` the event is written
  `deferred` and the call returns at once; on a `reject` trail it is written `confirmed`, which waits at most
  `audit.confirmTimeoutMs` (default 10 s) per event. For a non-transactional step that wait is spent inside the
  instance's journal write queue.

## Related

- [`@spinajs/audit`](../audit/README.md): trails, write modes, masking, reading the trail.
- [Workflow lifecycle listeners](../workflow/06-lifecycle-listeners.md): the events, when and where they are told.
- [`@spinajs/audit-scheduler`](../audit-scheduler/README.md): the same for the scheduler.
