---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
"@spinajs/orm-sqlite": minor
"@spinajs/electron": minor
---

`OrmDriver` gains `schemaExists(schema)` and `tablesIn(schema?)`: whether a schema exists, and the names of the tables and views in it (the connection's default schema without one, empty for a schema that does not exist). They run the new `SchemaExistsQueryBuilder` and `TablesInQueryBuilder`, compiled by the `SchemaExistsCompiler` and `TablesInCompiler` each driver registers: the PostgreSQL (and so PGlite), MySQL, MSSQL and SQLite drivers read their catalogs; a driver that registers none throws `NotSupported`. The Electron renderer bridge forwards both calls to the main process.
