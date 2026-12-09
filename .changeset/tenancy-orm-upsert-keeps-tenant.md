---
"@spinajs/tenancy-orm": major
---

In the all-tenants scope an upsert of a tenant table no longer moves or overwrites a row of another tenant. An upsert whose conflict row belongs to another tenant than the written row throws `TenantMismatch` before anything is written (one select per upsert statement), and the update half applies only to a row of the written row's tenant (SQLite, PostgreSQL, MySQL), so a row written by another tenant in between is kept. `orReplace()` / `InsertOrReplace`, an update half with raw expressions, and an upsert on SQL Server are refused there with `NotSupported`. Breaking for a caller that moved a row to another tenant by upsert: delete it and insert it in its new tenant.
