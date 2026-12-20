---
"@spinajs/orm": major
"@spinajs/orm-sqlite": major
"@spinajs/tenancy-orm": patch
---

`OrmDriver.schemaChangeTransaction(run)` is `driver.Transactions.schemaChange(run)`; `TableKeyOperations` no longer has `schemaChangeTransaction()`. On SQLite `SqliteTransactions.schemaChange()` turns enforced foreign keys off around the change and checks them before the commit, as before. The teams tenancy migration calls the new method.
