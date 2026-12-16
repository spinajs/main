---
"@spinajs/tenancy-http": patch
---

Every admin route that changes a tenant answers 409 `{ error: { code: "conflict" } }` when the lifecycle refuses the state of the tenant, instead of 500: create, suspend, migrate, export, and the domains and settings routes, besides delete and resume. `TenantStateConflict` of `@spinajs/tenancy-http/admin` is now the class of `@spinajs/tenancy-orm`.
