---
"@spinajs/tenancy-orm": minor
---

A schema-mode model joined to another model's select (a populate from a shared model) reads that tenant's table inside a tenant and throws `TenantRequired` with no tenant scope or in the all-tenants scope; a print with `toDB()` adds nothing.
