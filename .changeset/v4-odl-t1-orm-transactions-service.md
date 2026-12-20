---
"@spinajs/orm": minor
"@spinajs/orm-mssql": patch
---

`OrmDriver.Transactions` is the new `Transactions` service of a connection: one instance per driver, holding the transaction lifecycle, savepoints and their turns, `afterCommit`, written tables and session settings. `driver.transaction()` forwards to `driver.Transactions.run()`; the other transaction members of `OrmDriver` still work and forward to the service. An engine keeps implementing `_begin`, `_commit`, `_rollback`, `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint` and `_dispose` as protected members. `OrmDriver.Log` is public.
