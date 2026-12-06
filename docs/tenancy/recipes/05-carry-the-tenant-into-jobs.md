# Carry the tenant into queue jobs and scheduled runs

A job emitted while handling acme's request must run inside acme on the worker, and a scheduled task of acme must run inside acme. `@spinajs/tenancy/queue` writes the emitter's tenant into the message and runs the handler in it; `@spinajs/tenancy/scheduler` runs each scheduled run in the tenant of its schedule instance. Both check the tenant with the registry first.

## When to use

- A request queues background work (an export, a reindex, an email) that reads or writes the tenant's data.
- A job must never run without a tenant, or must never inherit one.
- A scheduled task runs once per tenant on its own timetable.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/queue` (for jobs), `@spinajs/scheduler` (for scheduled runs). Both are optional peer dependencies of `@spinajs/tenancy`.
- The import `@spinajs/tenancy/queue` in every process that emits or consumes, and `@spinajs/tenancy/scheduler` in every process that runs the scheduler loop.

## Steps

1. Import `@spinajs/tenancy/queue` once in the app entry of the web process and of the worker. It registers `TenantQueueHook`.
2. Mark the job with `@Job({ tenancy })`: `'carry'` (the default), `'required'` or `'none'`.
3. Emit the job inside the tenant (a tenant route, `runInTenant`). The hook writes the scope into the `x-spinajs-tenant` header.
4. In `execute()`, read the tenant with `requireTenant()`. The worker runs it inside the tenant the message names.

```ts sample
import '@spinajs/tenancy/queue';
import { Job, QueueJob } from '@spinajs/queue';
import { requireTenant, runInTenant } from '@spinajs/tenancy';

@Job({ tenancy: 'required' })
export class RebuildSearchIndex extends QueueJob {
  public Collection: string;

  public async execute() {
    const tenant = requireTenant();
    console.log(`reindexing ${this.Collection} of ${tenant.id}`);
    return { tenant: tenant.id, collection: this.Collection };
  }
}

// No tenant is needed here: the job has no tenant data.
@Job({ tenancy: 'none' })
export class PurgeExpiredSessions extends QueueJob {
  public async execute() {
    return { purged: true };
  }
}

// In a tenant route this is just RebuildSearchIndex.emit(...): the scope is already set.
export async function requestReindex(tenant: string, collection: string): Promise<string | undefined> {
  return runInTenant(tenant, () => RebuildSearchIndex.emit({ Collection: collection }));
}
```

## How it works

```mermaid
sequenceDiagram
  participant Web as Web process
  participant Hook as TenantQueueHook
  participant Broker
  participant Worker
  Web->>Hook: beforeEmit inside tenant acme
  Hook->>Broker: message with x-spinajs-tenant acme
  Broker->>Worker: deliver
  Worker->>Hook: aroundHandle(message, execute)
  Hook->>Hook: admitTenant('acme')
  Hook->>Worker: execute() inside tenant acme
```

On emit, the hook drops any `x-spinajs-tenant` header the caller set and writes the ambient scope: the tenant id, or `*:` and the reason for the cross-tenant scope. With no scope, it writes none.

On handle, the scope is always replaced, never inherited from the consumer's own context:

| `@Job({ tenancy })` | Message carries a tenant | Carries the cross-tenant scope | Carries none |
| --- | --- | --- | --- |
| `'carry'` (default) | runs inside it | runs across all tenants | runs with no scope |
| `'required'` | runs inside it | fails: `PermanentJobFailure` `tenant_required` | fails: `PermanentJobFailure` `tenant_required` |
| `'none'` | runs with no scope | runs with no scope | runs with no scope |

A carried tenant is admitted first (`admitTenant` with no principal). A tenant that is unknown or no longer active fails the job permanently (`tenant_unavailable`); a registry that cannot answer fails it like any other error, so the queue retries it.

The hook's `order` is `-100`, below the hook of `@spinajs/authz-queue` (`-50`), so the tenant is in place when that hook checks the job's `access`. See [Message hooks](../../queue/06-message-hooks.md).

## Variations

- **Scheduled runs.** Import `@spinajs/tenancy/scheduler` in every process that runs the scheduler loop. A run of a tenant's schedule instance runs inside that tenant once it is admitted; a run of the global instance runs with no scope. The store starts empty: no principal or scope of whatever woke the loop leaks in. A refused tenant fails the attempt, and the schedule's retry rules apply.

  ```ts
  import '@spinajs/tenancy/scheduler';

  // in a task body: ctx.tenant?.id and currentTenant()?.id name the instance's tenant
  ```

  See [Scheduled runs in a tenant](../08-scheduler.md) and [`@spinajs/scheduler`](../../scheduler/README.md#run-hooks-and-the-tenant-of-a-run).
- **Your own consumer.** For a message source that is not `@spinajs/queue`, admit the tenant the message names and write it into the store you run the handler in with `applyTenantScope`; see [Scope guards and entry-point glue](../02-scope-guards-and-entry-points.md#run-a-message-handler-in-the-tenant-the-message-names).
- **Spans per tenant.** Import [`@spinajs/tenancy-tracing`](../../tenancy-tracing/README.md): every span a job or run starts carries `spina.tenant.id`.

## Pitfalls

- **The hook imported only in the worker.** The emitting process writes no header, so a `'carry'` job runs with no tenant and a `'required'` job fails. Import `@spinajs/tenancy/queue` on both sides.
- **Options on a parent class.** `jobOptions` reads the job's own class: a subclass without its own `@Job({ tenancy })` is `'carry'`. Repeat the option on each job class.
- **Setting the header by hand.** The hook removes it on emit. Emit inside `runInTenant` instead.
- **A scheduler loop without the hook.** With no `ScheduleRunHook` at all, a tenant instance's runs fail with `InvalidOperation`; with another package's hook but not this one, they run with no tenant and tenant models throw `TenantRequired`.
- **Inline runs.** `SchedulerService.runInline` is not wrapped: it keeps its caller's scope.

## See also

- [Scheduled runs in a tenant](../08-scheduler.md)
- [Tenant admission and access](../04-admission-and-access.md)
- [Events and jobs](../../queue/01-events-and-jobs.md)
- [Run a job for every tenant](04-run-a-job-for-every-tenant.md)
