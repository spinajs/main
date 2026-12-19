---
'@spinajs/orm-postgres': major
'@spinajs/orm-pglite': major
---

`PostgresCatalogReader` reads the PostgreSQL catalog (PGlite included) for `driver.schema().tableInfo()`, `tableIndexes()` and `tableForeignKeys()`. The driver's members of the same names forward to the schema builder for now; a subclass of `PostgresOrmDriver` or `PgliteOrmDriver` that overrode one of them is no longer called by the ORM: register a subclass of `PostgresCatalogReader` over `CatalogReader` in its `resolve()` instead. The protected `schemaOf()` and `tableSchema()` are gone from `PostgresOrmDriver`; they live in the reader. `parseColumnDefault` is still exported and now returns `unknown`.
