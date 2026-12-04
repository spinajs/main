---
"@spinajs/tenancy-orm": minor
---

`TenantInsertHook` (a `ModelHook` of `@spinajs/orm`, order -100) sets the tenant column on a tenant-model instance before the ORM converts it, so `create()`, `getOrCreate()`, `new Model().insert()`, `Model.insert(instance)` and `save()` work inside a tenant without setting the column by hand, and the instance holds the tenant afterwards. Another tenant's id still throws `TenantMismatch`, an insert without a scope `TenantRequired`, and in the all-tenants scope the instance must name its tenant.
