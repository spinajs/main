---
'@spinajs/orm': major
'@spinajs/orm-sqlite': major
'@spinajs/orm-postgres': major
'@spinajs/orm-mysql': major
'@spinajs/orm-mssql': major
'@spinajs/electron': patch
---

`OrmDriver` no longer has `tableInfo()`, `tableIndexes()`, `tableForeignKeys()` or `foreignKeysEnforced()`, and the engine drivers no longer forward them. Use `driver.schema().tableInfo()`, `.tableIndexes()`, `.tableForeignKeys()` and `.foreignKeysEnforced()`; test `supportedFeatures().tableIndexes`, `.tableForeignKeys` and `.foreignKeyEnforcement` where code probed the optional member with `?.` (JavaScript that still writes `driver.tableIndexes?.()` silently gets `undefined`). A driver implements the reads in a `CatalogReader` subclass registered in its `resolve()`; without one `driver.schema().tableInfo()` refuses with `NotSupported`. `SqliteOrmDriver.foreignKeysEnforced()` stays as an engine member.
