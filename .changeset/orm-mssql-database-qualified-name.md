---
"@spinajs/orm-mssql": patch
---

A connection that sets `Database` and no `Options.Schema` can query again. A table name qualified with a database was written as `[<database>].[<table>]`, which SQL Server reads as schema `<database>` of the current database, so every model query (select, insert, update, delete, a has-many populate) and every `.database(name)` call failed with "Invalid object name". It is now written as `[<database>].[dbo].[<table>]`, the schema `tableIndexes()` and `tableForeignKeys()` read by default. An empty `Options.Schema` counts as no schema. With `Options.Schema` set, or without a database, the names are unchanged. A database that holds a schema of its own name was read through that schema by accident (`[<database>].[<table>]` named it) and is no longer read that way: such a database, created as a workaround for the old form, must set `Options.Schema` to that name.
