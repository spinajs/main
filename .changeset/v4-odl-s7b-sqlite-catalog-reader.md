---
'@spinajs/orm-sqlite': major
---

`SqliteCatalogReader` reads the SQLite catalog for `driver.schema().tableInfo()`, `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()`. The driver's members of the same names forward to the schema builder for now; a subclass of `SqliteOrmDriver` that overrode one of them is no longer called by the ORM: register a subclass of `SqliteCatalogReader` over `CatalogReader` in its `resolve()` instead. `SqliteOrmDriver.foreignKeysEnforced()` stays: it reads the writer handle.
