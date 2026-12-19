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

`OrmDriver` no longer has `tableInfo()`, `tableIndexes()`, `tableForeignKeys()` or `foreignKeysEnforced()`, and the engine drivers no longer forward them: `SqlDriver.tableInfo()` is gone with the abstract member, as are `SqliteOrmDriver.tableInfo()` / `tableIndexes()` / `tableForeignKeys()`, `PostgresOrmDriver.tableInfo()` / `tableIndexes()` / `tableForeignKeys()` with the copies `PgliteOrmDriver` inherited, the same three on `MySqlOrmDriver` and `MsSqlOrmDriver`, and the electron `RendererOrmDriverBridge.tableInfo()`. Use `driver.schema().tableInfo()`, `.tableIndexes()`, `.tableForeignKeys()` and `.foreignKeysEnforced()`; test `supportedFeatures().tableIndexes`, `.tableForeignKeys` and `.foreignKeyEnforcement` where code probed the optional member with `?.` (JavaScript that still writes `driver.tableIndexes?.()` silently gets `undefined`). A driver implements the reads in a `CatalogReader` subclass registered in its `resolve()`; without one `driver.schema().tableInfo()` refuses with `NotSupported`. `SqliteOrmDriver.foreignKeysEnforced()` stays as an engine member. The engine readers take their driver type as a parameter (`MsSqlCatalogReader<D extends MsSqlOrmDriver = MsSqlOrmDriver>`), so a reader subclass for a driver subclass types `this.driver` without a cast.
