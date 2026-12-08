---
"@spinajs/orm-mssql": patch
---

Joins of model queries run on SQL Server again. A joined table was written as `[<database>].[<table>]`, which SQL Server reads as schema `<database>`. So every belongs-to populate, many-to-many populate and model `leftJoin` / `innerJoin` / `rightJoin` failed with "Invalid object name", with or without `Options.Schema` (since 2025-10-13). A joined table now takes the same three-part name as the table of the query: `[<database>].[<schema>].[<table>]`, with `dbo` when the connection sets no schema. A join to a model on another database of the same server keeps that database. With `Options.Schema` set to an empty string, `tableIndexes()` and `tableForeignKeys()` read `dbo`, as the table names already do.
