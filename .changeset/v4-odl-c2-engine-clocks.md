---
'@spinajs/orm-sqlite': major
'@spinajs/orm-postgres': major
'@spinajs/orm-mysql': major
'@spinajs/orm-mssql': major
---

Each driver registers its clock compiler (`SqliteClockQueryCompiler`, `PostgresClockQueryCompiler`, which PGlite inherits, `MySqlClockQueryCompiler` or, when the connection is not pinned to UTC, `MySqlSessionClockQueryCompiler`, and `MsSqlClockQueryCompiler`) with the SQL of `driver.clock().now()`, `.ago()` and `.epochMillis()`, unchanged. Removed: `SqliteNowExpression`, `PostgresNowExpression`, `MySqlNowExpression`, `MySqlSessionNowExpression`, `MsSqlNowExpression`, `MySqlSessionSqlExpressions`, and `ago()` / `epochMillis()` of each driver's `SqlExpressions`; to change the database clock, subclass the driver's clock compiler and register it `.as(ClockQueryCompiler)` in `resolve()`.
