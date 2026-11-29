---
"@spinajs/orm-mssql": patch
---

A connection that sets `Database` and no `Options.Schema` can query again. A table name qualified with a database was written as `[<database>].[<table>]`, which SQL Server reads as schema `<database>` of the current database, so every model query (select, insert, update, delete, a has-many populate) and every `.database(name)` call failed with "Invalid object name". It is now written as `[<database>].[dbo].[<table>]`, the schema `tableIndexes()` and `tableForeignKeys()` read by default. With `Options.Schema` set, or without a database, the names are unchanged.
