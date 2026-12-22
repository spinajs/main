# `@spinajs/tenancy`

The tenant scope of a SpinaJS application: which tenant the current request, message or job belongs to.

- `runInTenant(tenant, fn)` and `runAcrossTenants(reason, fn)` set the scope; `currentTenant()`, `requireTenant()` and `tenantScope()` read it. No scope is not "all tenants": code that needs a tenant throws `TenantRequired`.
- Inside one tenant, `runInTenant` of another throws `TenantSwitchDenied`; leave through `runAcrossTenants(reason)` first.
- Ports: `TenantRegistry`, `TenantResolver`, `TenantAccess`.
- Code that writes the `Tenant` store key itself (entry-point glue) writes only scopes made by `tenantScopeOf` or `allTenantsScope`, which validate and freeze them.
- A guard registered with `onTenantScopeChange` is also called for a change that changes nothing (no scope to no scope, all tenants to all tenants), so it compares `kind` and the tenant id itself.
- A new scope starts with an empty authz request cache; re-entering the tenant one is already in keeps it.

The scope lives in the request store the framework already shares, so `runAs` keeps it and log lines carry it as `Tenant`. This package depends on neither the ORM, http nor authz; `@spinajs/tenancy-http` and `@spinajs/tenancy-orm` build on it.

## Files

`import '@spinajs/tenancy/fs'` (needs `@spinajs/fs`) adds the file provider `fsTenant`. The entry `{ service: 'fsTenant', name: 'uploads', provider: 'uploads-shared' }` in `fs.providers` keeps the files of tenant `acme` under `tenants/acme/` of `uploads-shared` (option `prefix`, which holds `${tenant}` once), or on a provider of the tenant's own (option `dedicated`, `{ bigcorp: 'bigcorp-bucket' }`); no path reaches above it; one backend serves one tenant provider. With no tenant scope, or across all tenants, every action of it throws `TenantRequired`; inside a tenant the backend, a dedicated provider and any other provider that sits on one of them are refused with `InvalidOperation`. An entry with a bad option (a `prefix` that could leave the tenant's folder, no `provider`) fails the boot with `InvalidConfiguration`. A dedicated provider that is not one tenant's own, and a tenant provider (or a provider on top of one) that `@spinajs/authz-fs` guards, or that `@spinajs/upload`, email templates, log targets or a temporary file system name (they run with no tenant scope), fail the boot with `InvalidOption`. See [Files per tenant](../../docs/tenancy/09-files-per-tenant.md).

## Registry and access

- `tenancy.registry` names the `TenantRegistry` (default `ConfigTenantRegistry`, the tenants listed under `tenancy.tenants`; `MemoryTenantRegistry` for tests). `tenantRegistry()` answers it behind a cache of `tenancy.registryCacheMs` (5000) that has `invalidate(id)`; `tenantChanged(id)` announces a change to every cache the `TenantChangeBus` reaches.
- `tenancy.access` names the `TenantAccess` (default `PrincipalAttributeTenantAccess`: the principal's `attributes.tenants` holds the tenant id).
- `admitTenant(proposal, principal)` answers the record of a tenant that is known, active and open to the principal, or throws `TenantUnavailable`.
- `forEachTenant(fn, { concurrency, states })` runs `fn` in every tenant and reports the failures.

## Scheduler

`import '@spinajs/tenancy/scheduler'` (needs `@spinajs/scheduler`) registers a run hook: a run of a tenant's schedule instance executes inside that tenant once the registry still knows it as active (an unknown, provisioning, suspended, deleting or deleted tenant fails the attempt with `TenantUnavailable`), and a run of a global schedule executes with no tenant scope. The tenant is the one of the instance the run belongs to, never the scope of the code that drives or wakes the loop; the run starts from an empty request store, so it runs as no principal. `RunContext.tenant` names the tenant inside the task. Import it in every process that runs the scheduler loop: without a run hook the scheduler refuses the runs of tenant instances.

It also lists the active tenants for `@Schedule(name, { tenancy: 'each' })`: every active tenant gets its own instance of such a schedule within `scheduler.tenancy.reconcileInterval`, and a tenant that is suspended or deleted has its instance orphaned until it is active again. Inside a tenant scope the scheduler service addresses that tenant's instances: `spinajs scheduler:pause close-day --tenant acme`. With no tenant scope it shows only the global schedules and their runs; across all tenants (`runAcrossTenants(reason, …)`, `--all-tenants "<reason>"`) every instance.

## Queue

`import '@spinajs/tenancy/queue'` (needs `@spinajs/queue`) registers a message hook: a message emitted inside a tenant scope carries it in the header `x-spinajs-tenant`, and its handler runs in that scope, also after a retry or a redelivery. A value the caller or a hook of a higher order wrote under that name is replaced: the hook writes after them. The header is as trustworthy as the broker: whoever can publish to it, or call `QueueClient.emit()` directly, can name any tenant. `@Job({ tenancy: 'required' })` refuses a message that names no single tenant (dead-lettered, reason `tenant_required`); `@Job({ tenancy: 'none' })` always runs with no scope.

## CLI

With `@spinajs/tenancy` installed, every `spinajs` command accepts `--tenant <id>` (the command runs inside that tenant once the registry knows it as active; an unknown or inactive tenant, or an id written in another case or with spaces, stops the command with `TenantUnavailable`) or `--all-tenants <reason>` (it runs across all tenants, and the reason is logged); an option given twice stops the command. Without either, the command runs with no tenant scope, also when the process that runs the CLI has one, and code that touches a tenant model throws `TenantRequired`. The CLI finds the hook through this package's `system.dirs.cli`; nothing is imported by the application. The options belong to the program, so a command's own option of the same name never receives a value, not even its default. The scope covers the command's `execute()` and the work it starts; its `onCreation`, `onPreAction` and `onPostAction` run outside it.

## Workflow

`import '@spinajs/tenancy/workflow'` (needs `@spinajs/workflow`) records the tenant a workflow instance is started in and runs every activation, timer, signal and compensation of it there, also after a restart; an instance of a tenant that is suspended or deleted waits until its tenant is active again. A signal, cancel, retry or restart of a tenant's instance from another tenant throws `TenantMismatch`, and from code with no tenant scope `TenantRequired`: a webhook enters the instance's tenant first (`runInTenant(tenantOf(event), () => workflows.signal(id, 'paid', event))`). Across all tenants it is allowed and logged with the reason. `get`, `details` and `list` show, inside a tenant, its instances; with no tenant scope, the instances of no tenant only; across all tenants (`runAcrossTenants(reason, …)`), every instance. Instance ids are shared by all tenants: an application that passes its own `id` to `start()` puts the tenant into it (`acme:order-17`), or the second tenant's start of the same id throws `TenantMismatch`.
