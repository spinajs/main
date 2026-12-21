# Workflow instances in a tenant

A workflow activation has no request, so its tenant comes from the instance: `__workflow.Tenant` records the tenant the instance was started in (`NULL` for an instance of no tenant, and for every instance that existed before the column). `import '@spinajs/tenancy/workflow'` (needs `@spinajs/workflow`) registers `TenantWorkflowTenancy`, which runs every activation, timer, signal and compensation of an instance in its tenant, also after a restart; an instance of a tenant that is suspended or deleted waits until its tenant is active again.

```ts
// once, in every process that starts, signals or runs workflows
import '@spinajs/tenancy/workflow';

// inside a request of tenant acme: the instance belongs to acme
await workflows.start('order', input, { id: `acme:${order.id}` });

// a webhook has no tenant scope: it enters the instance's tenant first
await runInTenant(tenantOf(event), () => workflows.signal(id, 'paid', event));
```

## How it works

`TenantWorkflowTenancy` implements the `WorkflowTenancy` port of `@spinajs/workflow`:

1. `start()` records `tenantForStart()`: the tenant of the caller's scope, or none with no scope or across all tenants.
2. Every activation runs inside `aroundActivation()`. For an instance of a tenant it calls `admitTenant(id)` with no principal, then runs the activation in `tenantScopeOf(id)`; an instance of no tenant runs with no scope.
3. In both cases the request store starts empty: the scope, the principal and every other key of the code that ticks the engine stay behind, and the activation runs as no principal.
4. `entersActivations()` answers `true`. A process without the import (the default `NoWorkflowTenancy` answers `false`) leaves every instance of a tenant to a replica that has it: its engine does not claim them, so they stay due.

| The instance's tenant when the activation starts | Result |
| --- | --- |
| an active tenant | the activation runs inside it; `currentTenant()` names it |
| none | the activation runs with no scope; a tenant model throws `TenantRequired` |
| unknown to the registry | `TenantUnavailable` (`unknown`): the activation does not run |
| `provisioning`, `suspended`, `deleting` or `deleted` | `TenantUnavailable` (`inactive`): the activation does not run |

## Important behaviour

- **Writes follow the instance's tenant.** `signal`, `cancel`, `retry` and a `start` that meets an existing id reach a tenant's instance from that tenant, or across all tenants (`runAcrossTenants(reason, …)`), where the write is logged with the reason. From another tenant they throw `TenantMismatch` (`cannot <action> workflow instance '<id>' from tenant "<t>": it belongs to another tenant`); with no tenant scope `TenantRequired` (`workflow instance '<id>' belongs to tenant "<t>"; <action> it inside runInTenant()`). An instance of no tenant is reached from anywhere. That is the service: over `@spinajs/workflow-http` a request inside a tenant gets 404 for it.
- **Reads follow the scope.** `get`, `details` and `list` show, inside a tenant, its instances; with no tenant scope, the instances of no tenant only; across all tenants, every instance. A tenant's instance read from elsewhere answers `undefined`.
- **A workflow started with no scope or across all tenants** records no tenant, and its activations run with no scope: code in it that touches a tenant model throws (fail closed). Global workflows such as onboarding a new tenant start this way.
- **An activation whose tenant cannot be entered does not run.** The engine logs the error and keeps the claim until its lease expires, so the instance is tried again after `workflow.leaseTtl`; nothing is lost. Each such claim takes one of the tick's slots (`workflow.concurrency`): at the defaults, a suspended tenant with N due instances takes about N / 600 of one replica's claim capacity.
- **Instance ids are shared by all tenants.** `__workflow.Id` is the only key: an id an application chooses itself is taken for every tenant once one tenant used it, and the second tenant's `start` of it throws `TenantMismatch`. Put the tenant into the id (`acme:order-17`).
- **Schema-mode applications.** The engine and the service open their transactions on the workflow connection of the calling scope (`scopedWorkflowDriver()`). When `db.Aliases.workflow` names the connection of the tenant's models, inside a tenant whose tables are in a schema of their own a transactional step's writes, its journal row and its fence commit in one transaction on the tenant connection, the instance's status writes run there as separate statements, and `start`, `signal` and `retry` work there. Claims, heartbeats and releases stay on the base connection. Each step takes a socket from the tenant's pool: size `tenancy.orm.pool.Max` for the activations one tenant runs at once (up to `workflow.concurrency`). Row-mode applications are not affected.

## When the tenant is deleted

The import also registers `TenantWorkflowPart` (part `workflow`, order 30), so a tenant's deletion removes the tenant's
instances, running ones included, with their steps and events (`deleteWorkflowTenantRows`). It runs before the data
parts, so from then on the engine no longer claims and refuses them every lease period. See
[What a deletion leaves](../tenancy-orm/08-export-and-delete.md#what-a-deletion-leaves).

## Related

- [Tenant admission and access](04-admission-and-access.md): what `admitTenant` checks.
- [`@spinajs/workflow`: operating instances](../workflow/05-operations.md#tenants).
