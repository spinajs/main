---
"@spinajs/orm-sql": patch
---

A self join of a model whose table is its class name in another letter case (`Folder` on table `folder`, `Folder.query().leftJoin('Parent')`) declared the aliases `$folder$` and `$Folder$`, one name to SQLite (and to SQL Server or MySQL with case-insensitive names), so the statement failed. A table named exactly like its model declared `$Folder$` twice and failed on every database. The query's own alias now steps aside to `$folder_1$` when a join of the query already uses its name in any letter case. An alias set with `setAlias()` is kept as given. On a database with case-sensitive names (PostgreSQL, MySQL on Linux) such a self join worked and its query was aliased `$folder$`; it is now `$folder_1$`, so raw SQL in that query that names `$folder$` must give the query its alias with `setAlias()` instead of naming the implicit one.
