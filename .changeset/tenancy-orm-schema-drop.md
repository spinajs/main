---
"@spinajs/tenancy-orm": minor
---

`TenantProvisioner.drop()` drops a tenant's schema only when it carries the row's mark and the drop would take nothing outside it (it answers `blocked` with those objects, of any kind, and drops nothing; `busy` when a unit of work holds one of its tables or sequences past the lock timeout), and replaces it, in the same transaction, by a tombstone with a refusing view for every relation the schema held.
