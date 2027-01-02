---
"@spinajs/authz-orm": patch
"@spinajs/authz-http": patch
---

`DbDecisionLog` and `DbDecisionAudit` write outside a transaction that is open where the check runs, so decision records and audit entries stay when it rolls back; an `admin` entry still goes with the change it records. On PostgreSQL, MySQL and SQL Server the write takes another connection of the pool. On SQLite and PGlite it waits for the end of the transaction, so do not await `record()` or `write()`, or dispose the authz service, inside one there.

`@Unscoped` of `@spinajs/authz-http` hands its audit entry to `AuthzService.audit()` and no longer waits for the write, so a request inside a transaction does not wait for itself. A failed write is logged and no longer fails the request.
