---
"@spinajs/orm": major
"@spinajs/orm-postgres": major
"@spinajs/orm-mysql": major
"@spinajs/orm-mssql": major
"@spinajs/orm-sqlite": major
"@spinajs/orm-sql": major
"@spinajs/orm-pglite": major
"@spinajs/electron": major
---

`OrmDriver` no longer has `CurrentTransaction`, `TransactionInScope`, `afterCommit()`, `recordWrite()`, `writtenTables()`, `sessionSettingsInScope()`, `lockTableShared()`, `releaseTransactionStorage()` or the protected `sessionSettings()`, `withSessionSettings()`, `outsideTransaction()` and `assertInTransaction()`. Use `driver.Transactions`: `Current`, `InScope`, `afterCommit()`, `recordWrite()`, `writtenTables()`, `sessionSettings()`, `lockTableShared()`, `releaseStorage()`, `withSessionSettings()`, `outsideTransaction()`, `assertInTransaction()`. `driver.transaction()` stays and forwards to `driver.Transactions.run()`.

The forwarding members this release removes stopped steering transactions when `Transactions` arrived: since then a driver subclass that overrides `sessionSettings()`, `withSessionSettings()`, `outsideTransaction()` or `assertInTransaction()` changes nothing, because transactions call the `Transactions` service. Override them in a `Transactions` subclass registered `.as(Transactions)` in the driver's `resolve()`.
