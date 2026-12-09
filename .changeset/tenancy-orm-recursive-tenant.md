---
"@spinajs/tenancy-orm": minor
---

A recursive query on a tenant table (`withRecursive()`, a `@Recursive()` has-many populate, a recursive select without a model) runs inside a tenant instead of throwing `NotSupported`: the tenant condition confines both members of the CTE, so the walk returns no row of another tenant and does not go below one, and the model's soft-delete and archive filters stay out of the tenant group, where the walk keeps them. A caller's own `where('tenant_id', ...)` is no longer taken for the tenant condition.
