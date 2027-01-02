---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
"@spinajs/authz-orm": patch
---

A lock that is not granted in time is reported as `LockTimeout` (extends `OrmException`): SQLSTATE `55P03` on PostgreSQL and PGlite, error 1205 on MySQL, 1222 on SQL Server.

`driver.Transactions.limitLockWait(seconds)` limits how long a statement waits for one lock, until the outermost transaction ends. PostgreSQL and PGlite apply it with `SET LOCAL lock_timeout`; on the other engines it changes nothing.

On PostgreSQL `lockTableShared()` takes `SHARE ROW EXCLUSIVE` in place of `SHARE`: one transaction holds it at a time, so two that lock a table and then write it no longer end in a deadlock. It still keeps writers off and lets readers go on.

`authz:ancestors-rebuild` uses both, on every driver that extends the PostgreSQL one. A rebuild that ends with MySQL's lock wait timeout now fails with the same `could not lock the tables of the rebuild in time` error.
