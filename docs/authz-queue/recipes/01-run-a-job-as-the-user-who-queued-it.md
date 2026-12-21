# Run a job with the rights of the user who queued it

A user asks for slow work (an export, a bulk update) and a worker does it later, in another process, with no request and no session. Without help, the worker runs as `UNATTENDED` and every check denies it. With `@spinajs/authz-queue`, the emitter's principal travels on the message, and `@Job({ runAs: 'initiator' })` runs the handler as that user: the same grants, the same ceiling, the same audit trail as the request.

## When to use

- A request queues work that must respect what the requesting user may do.
- A job must be refused before it starts when its user lacks a permission, and must not be retried.
- A scoped API token or an agent queues work, and the job must stay as narrow as the token.

## What you need

- Packages: `@spinajs/authz-queue`, `@spinajs/authz` with a booted domain, `@spinajs/queue` and a transport.
- `import '@spinajs/authz-queue'` in the entry of every process that emits or consumes: an emitter without it stamps nothing, and a worker without it ignores `runAs` ([Install](../README.md#install)).
- A permission model that grants the job's permission, such as `@spinajs/authz-rbac` ([Protect an operation with a permission](../../authz/recipes/01-protect-an-operation.md)).

## Steps

1. Mark the job `@Job({ runAs: 'initiator' })`. The handler then runs as the principal that was current when the message was emitted.
2. Add `access` and `resource` to check a permission before `execute()` runs. `resource` receives the job instance, with its fields filled from the message. A denial fails the job for good: it is marked `dead` and `execute()` never runs. The amqp and stomp transports dead-letter it without a retry.
3. Inside `execute()`, check anything that needs a loaded row with `authz().current()`, as an HTTP route would.
4. Emit the job where the user's principal is current: inside an HTTP request, or inside `authz().runAs(user, reason, fn)`.

```ts sample
import '@spinajs/authz-queue';
import { authz } from '@spinajs/authz';
import { Job, QueueJob } from '@spinajs/queue';

@Job({
  runAs: 'initiator',
  access: ['project:export', 'project:manage'],
  resource: (job: ExportProjectReport) => ({ type: 'project', id: job.ProjectId }),
})
export class ExportProjectReport extends QueueJob {
  public ProjectId: string;
  public IncludeCosts: boolean;

  public async execute() {
    const me = authz().current();
    if (this.IncludeCosts) {
      // Not part of `access`: a job without costs needs no finance permission.
      await authz().assert(me, 'project:read-costs', { type: 'project', id: this.ProjectId });
    }
    return { file: `exports/project-${this.ProjectId}.csv`, requestedBy: me.id };
  }
}

// Call it inside a request: the signed-in user's principal is stamped on the message.
export async function requestExport(projectId: string, includeCosts: boolean) {
  return ExportProjectReport.emit({ ProjectId: projectId, IncludeCosts: includeCosts });
}
```

## How it works

```mermaid
sequenceDiagram
  participant Req as Request (as alice)
  participant Hook as AuthzQueueHook
  participant Broker
  participant Worker as Consumer
  participant Job as ExportProjectReport
  Req->>Hook: beforeEmit(message)
  Note over Hook: Initiator = { type: 'user', id: 'alice', ceiling? }
  Hook->>Broker: message
  Broker->>Worker: deliver
  Note over Worker: queue_jobs row as SYSTEM, initiator must match the row
  Worker->>Hook: aroundHandle(message, execute)
  Note over Hook: principal from InitiatorPrincipalFactory
  Hook->>Job: runAs(alice, 'job:ExportProjectReport') then check access, then execute()
  Job-->>Worker: result, or JobAccessDenied (dead, no retry)
```

- `AuthzQueueHook.beforeEmit()` deletes any `Initiator` the caller set and writes the current principal as `{ type, id, ceiling? }`. A delegated or impersonating principal is not stamped, so its job runs unattended.
- On the worker, `InitiatorPrincipalFactory.principalOf()` rebuilds the principal from the stamp. The default factory reads no user record: the principal has the stamped type, id and ceiling, `source: 'queue'`, and no attributes.
- The hook runs the handler inside `runAs(principal, 'job:<Name>', ...)`, so every check, `assert()` and ORM `.accessible()` call in the handler sees that principal, and the audit records the reason.
- `access` passes when any one permission is allowed without conditions on `resource(job)`. Without `resource`, each permission is checked on its type-level resource (`project:export` on `{ type: 'project' }`). A denial throws `JobAccessDenied`, a `PermanentJobFailure` with the reason `access_denied`. A role held in one org does not pass a type-level check.

The full flow, the stamp table and every edge case: [Job authorization](../01-job-authorization.md#how-it-works).

## Variations

- **Reload the user when the job runs.** The default factory trusts the stamp, so a user banned after queuing still acts. With `@spinajs/users`, `import '@spinajs/users/queue'`: a deleted, inactive or banned user's job then runs as `UNATTENDED` ([Jobs run as their initiator](../../users/16-jobs-run-as-initiator.md)). Without it, write your own [initiator principal factory](../02-initiator-principal-factory.md).
- **Maintenance jobs as `SYSTEM`.** `@Job({ runAs: 'system' })` ignores the emitter. The class also needs `@SystemTask(reason)` (from `@spinajs/queue`) or an `access` list, or the job is refused with `system_task_missing`:

  ```ts sample
  import '@spinajs/authz-queue';
  import { Job, QueueJob, SystemTask } from '@spinajs/queue';

  @SystemTask('removes export files older than 30 days')
  @Job({ runAs: 'system' })
  export class PurgeOldExports extends QueueJob {
    public async execute() {
      return { purged: 0 };
    }
  }
  ```

- **A job that works on every record.** Check it at `$global`, so that a role held in one org or tenant cannot start it:

  ```ts sample
  import '@spinajs/authz-queue';
  import { GLOBAL } from '@spinajs/authz';
  import { Job, QueueJob } from '@spinajs/queue';

  @Job({ runAs: 'initiator', access: 'project:manage', resource: () => GLOBAL })
  export class RebuildEveryProject extends QueueJob {
    public async execute() {
      return { rebuilt: true };
    }
  }
  ```

- **A role held per tenant.** With `@spinajs/tenancy/queue` the job runs inside the tenant it was queued in before `access` is checked. Name the tenant with `resource: () => ({ type: 'tenant', id: requireTenant().id })` and add `tenant` to the permission's `types` (`authz.permissions.<name>.types`).
- **A scoped token stays scoped.** A principal with a ceiling ([Limit a token or an agent](../../authz/recipes/04-limit-a-token-or-an-agent.md)) is stamped with it, and the job is narrowed the same way. A malformed ceiling is stamped as deny-all.
- **Event handlers as the emitter.** `@Event()` handlers always run as `UNATTENDED`. To act as the emitter, rebuild it from `event.Initiator` with the registered `InitiatorPrincipalFactory` and wrap the work in `runAs` yourself; see the example in [Job authorization](../01-job-authorization.md#act-on-an-event-as-the-user-who-emitted-it).
- **Queue work from cron or the CLI for a user.** Wrap the `emit()` in `authz().runAs(user, reason, fn)` ([Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md)).

## Pitfalls

- **No `runAs` means no rights.** A job without it, with a mistyped value, or emitted where no principal is current, runs as `UNATTENDED`, and every check denies it.
- **`access` accepts no conditional grant.** The hook loads no row, so a role held in one scope, checked without naming that scope, and a grant with a row condition are refused, and the job is `dead` at once. Name the scope in `resource`, or check in `execute()` with the loaded row, as `IncludeCosts` does above.
- **Do not put a user id in the payload of a `SYSTEM` job and trust it.** Any emitter can name any user. Run as the initiator and check their right to act on the target.
- **The broker is trusted.** `Initiator` is plain JSON with no signature: anyone who can write to the broker can name any principal for a `runAs: 'initiator'` job.
- **`runAs` is not inherited.** A subclass of a `runAs: 'initiator'` job needs its own `@Job({ runAs })`.

## See also

- [Job authorization](../01-job-authorization.md)
- [Initiator principal factory](../02-initiator-principal-factory.md)
- [Run code without a signed-in user](../../authz/recipes/03-run-code-without-a-user.md)
- [Carry request context into job and event handlers](../../queue/recipes/07-carry-context-into-handlers.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
