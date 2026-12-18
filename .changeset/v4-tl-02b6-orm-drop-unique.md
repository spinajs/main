---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
---

`AlterTableQueryBuilder.dropUnique(columns)` drops every unique key over exactly those columns, in that order, whatever name the database gave it: `driver.schema().alterTable('teams', (t) => t.dropUnique(['slug']))`. The primary key and partial indexes never match, and with no match it throws `OrmException` and changes nothing. The `alterTable()` may change nothing else (otherwise `NotSupported` before anything runs), and its `toDB()` throws `NotSupported`. `OrmDriver.schemaChangeTransaction(run)` runs a schema change in a transaction. Both go through the new `TableKeyOperations` service, which PostgreSQL (and PGlite), MySQL and MSSQL register; on a driver without one the drop throws `NotSupported`. `MsSqlOrmDriver.tableSchemaName()` is now public.
