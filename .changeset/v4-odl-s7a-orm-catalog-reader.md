---
'@spinajs/orm': minor
'@spinajs/orm-sqlite': patch
'@spinajs/orm-postgres': patch
'@spinajs/orm-mysql': patch
'@spinajs/orm-mssql': patch
---

The schema builder reads the catalog of a connection: `driver.schema().tableInfo()`, `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()`, answered by the `CatalogReader` the engine registers. `supportedFeatures()` says which optional reads a driver answers (`tableIndexes`, `tableForeignKeys`, `foreignKeyEnforcement`); the builder refuses the others with `NotSupported`. The ORM's model boot, migration service, schema diff and write capture read through the builder; schema diff and write capture read indexes, foreign keys and enforcement only where the flag is set. The engines set their flags.
