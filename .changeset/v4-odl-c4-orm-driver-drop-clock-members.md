---
'@spinajs/orm': major
'@spinajs/orm-sql': major
'@spinajs/orm-sqlite': major
'@spinajs/orm-postgres': major
'@spinajs/orm-pglite': major
'@spinajs/orm-mysql': major
'@spinajs/orm-mssql': major
'@spinajs/electron': major
---

`OrmDriver` no longer has `now()`, `ago()` or `epochMillis()`: use `driver.clock().now()`, `.ago(amount, unit)` and `.epochMillis()`. The exported driver classes (`SqlDriver`, `SqliteOrmDriver`, `PostgresOrmDriver`, `PgliteOrmDriver`, `MySqlOrmDriver`, `MySqlSSHOrmDriver`, `MsSqlOrmDriver`, `RendererOrmDriverBridge`) lose the same members. `NowExpression` is removed, and so are `SqlExpressions.ago()` and `SqlExpressions.epochMillis()`: a driver's `ClockQueryCompiler` holds that SQL, and the base compiler no longer reads them. A driver that registers no clock compiler refuses `now()`, `ago()` and `epochMillis()` with `NotSupported`.
