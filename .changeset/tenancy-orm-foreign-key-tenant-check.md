---
"@spinajs/tenancy-orm": major
---

An insert or update of a tenant table that sets the foreign key of a `@BelongsTo` whose target is a tenant model now throws `TenantMismatch` when the key names no row of the written row's tenant (a row of another tenant, or no row at all), before anything is written. It is checked in every scope, with or without a model, and through `update(data)`; in the all-tenants scope against the inserted row's tenant, or the tenants of the rows an update changes. The check reads the target table in the statement's transaction: one select per such key the statement sets, none otherwise. `NULL` is not checked; a raw SQL value for such a key is refused with `InvalidOperation`. A foreign key with no declared relation, and the keys of a shared table, are not checked. `TenantScopeMiddleware.beforeQueryExecution()` now returns a promise; a caller that invokes it directly awaits it.
