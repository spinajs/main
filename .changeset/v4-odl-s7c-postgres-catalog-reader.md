---
'@spinajs/orm-postgres': major
---

`PostgresCatalogReader` reads the PostgreSQL catalog (PGlite included) for `driver.schema().tableInfo()`, `tableIndexes()` and `tableForeignKeys()`. The driver's members of the same names forward to the schema builder for now; a subclass of `PostgresOrmDriver` that overrode one of them is no longer called by the ORM: register a subclass of `PostgresCatalogReader` over `CatalogReader` in its `resolve()` instead. `parseColumnDefault` is still exported.
