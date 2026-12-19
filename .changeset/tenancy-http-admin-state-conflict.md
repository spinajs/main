---
"@spinajs/tenancy-http": patch
---

Every admin route that changes a tenant answers 409 instead of 500 when the lifecycle refuses the state of the tenant: create, suspend, migrate, export, and the domains and settings routes, besides delete and resume. The answer is a problem document (title "Tenant State Conflict"), as for a duplicate id; delete and resume answered `{ error: { code: "conflict" } }` before. Importing `@spinajs/tenancy-http/admin` maps tenancy-orm's `TenantStateConflict` through the http error map, so every route of the application answers it with 409. `TenantStateConflict` of `@spinajs/tenancy-http/admin` is now the class of `@spinajs/tenancy-orm`.
