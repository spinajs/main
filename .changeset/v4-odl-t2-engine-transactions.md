---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
"@spinajs/orm-sqlite": minor
"@spinajs/orm-sql": patch
---

`lockTableShared()` lives on `Transactions`: each engine registers its subclass, `PostgresTransactions` (PGlite inherits it), `MySqlTransactions`, `MsSqlTransactions` and `SqliteTransactions`, which take the same lock as before. `driver.lockTableShared()` forwards to `driver.Transactions.lockTableShared()`. To change the lock in a driver subclass, extend the engine's `Transactions` subclass and register it `.as(Transactions)` in `resolve()`.
