---
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": major
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-pglite": patch
"@spinajs/orm-mssql": patch
---

The drivers use `driver.Lifecycle` for state, reconnects, health checks and pool settings. `SqliteOrmDriver` no longer has a protected `withReconnect()`: its SQLITE_BUSY retry is private, and a subclass that overrode it overrides nothing.
