---
"@spinajs/tenancy-orm": patch
---

An insert in the all-tenants scope that sets the tenant column to a value no tenant scope can have (a blank id, `'T1'`, `'t1 '`, a tab, an id with a zero-width character) is refused with `TenantRequired` before anything is written. It used to insert a row that no tenant ever reads. The check is the one a tenant scope's id passes (`isTenantId()` of `@spinajs/tenancy`).
