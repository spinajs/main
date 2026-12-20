---
"@spinajs/tenancy-orm": patch
---

A process that hears a tenant change on the `TenantChangeBus` closes its connections of that tenant only when the tenant is `deleting` or `deleted`, or has another schema. A change of a `suspended` or `provisioning` tenant no longer cuts a running seeder or export of the tenant; its requests, jobs and socket handshakes are refused as before. `TenantLifecycle.suspend()` still releases the tenant's connections in the process that calls it.
