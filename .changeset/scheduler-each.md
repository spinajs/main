---
"@spinajs/scheduler": minor
"@spinajs/tenancy": minor
---

`@spinajs/scheduler`: `@Schedule(name, { tenancy: 'each' })` (or `tenancy: 'each'` on a configured schedule) gives every active tenant its own instance of the schedule, with its own lease, pause, failure count and misfire handling; its runs execute inside their tenant. The instances follow the active tenants every `scheduler.tenancy.reconcileInterval` (60 s): a new tenant's instance starts at the next occurrence, the instance of a tenant that is no longer active is orphaned (`scheduler:prune` deletes it) and revived when the tenant is active again. A replica runs at most `scheduler.tenancy.concurrency` (10) tenant runs at once. The tenants come from the port `ScheduleTenancy`; without `@spinajs/tenancy/scheduler` a per-tenant schedule has no instance and never runs. `tenancy: 'each'` cannot be combined with `runOn: 'all'`. A schedule is global or per tenant: the definition sync orphans a row of the other kind and the loop never fires it. A process without a tenant source leaves the instances other replicas created alone and neither fires nor claims them: they stay due for a replica that has it. As a backstop, a tenant run is refused also when the application registered a `ScheduleRunHook` of its own (before, that hook let the run execute with no tenant scope). A pass that orphans every live instance logs a warning.

`@spinajs/tenancy/scheduler`: `TenantScheduleTenancy` lists the active tenants of the registry for per-tenant schedules.
