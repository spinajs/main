---
"@spinajs/scheduler": major
"@spinajs/tenancy": patch
---

The body of a tenant's run starts only inside that tenant, as the tenant source (`ScheduleTenancy.visibility()`) sees the scope at the innermost `next()` of the hook chain; otherwise the attempt fails with `InvalidOperation` before the body starts. Before, a hook that let the run through without entering the tenant ran the body with no tenant scope. `ScheduleTenancy` gets `entersRuns()`: the loop leaves tenant work due, and a tenant run is refused, while it answers `false`; `NoScheduleTenancy` answers `false`, `@spinajs/tenancy/scheduler`'s source answers whether `TenantScheduleRunHook` is registered.
