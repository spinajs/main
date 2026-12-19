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

`OrmDriver` no longer has `schemaExists()`, `tablesIn()`, `schemaComment()`, `createSchema()`, `schemaCommentStatement()`, `schemaNameRefusal()` or `dropSchema()`, so `SqlDriver`, `SqliteOrmDriver`, `PostgresOrmDriver`, `PgliteOrmDriver`, `MySqlOrmDriver`, `MsSqlOrmDriver` and the electron `RendererOrmDriverBridge` no longer have them either. Use `driver.schema().schemaExists()`, `.tablesIn()`, `.schemaComment()`, `.createSchema(name, (s) => s.comment(text))`, `.schemaCommentStatement()`, `.schemaNameRefusal()` and `.dropSchema(name, drop)`. `schemas()` and `optionsForSchemas()` stay on the driver.
