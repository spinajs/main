---
'@spinajs/orm-mysql': major
'@spinajs/orm-mssql': major
---

`MySqlCatalogReader` and `MsSqlCatalogReader` read the catalog for `driver.schema().tableInfo()`, `tableIndexes()` and `tableForeignKeys()`. The drivers' members of the same names forward to the schema builder for now; a driver subclass that overrode one of them is no longer called by the ORM: register a subclass of the engine's catalog reader over `CatalogReader` in its `resolve()` instead. `parseColumnDefault` is still exported from `@spinajs/orm-mysql`.
