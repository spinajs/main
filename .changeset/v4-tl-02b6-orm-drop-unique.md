---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
---

`OrmDriver.dropUnique(table, columns)` drops every unique key over exactly those columns, in that order, whatever name the database gave it; the primary key and partial indexes never match, and with no match it throws `OrmException` and changes nothing. `OrmDriver.schemaChangeTransaction(run)` runs a schema change in a transaction. Both go through the new `TableKeyOperations` service, which PostgreSQL (and PGlite), MySQL and MSSQL register; a driver without one throws `NotSupported` from `dropUnique()`. `MsSqlOrmDriver.tableSchemaName()` is now public.
