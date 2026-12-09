---
"@spinajs/orm-sql": patch
---

A self join of a model whose table is its class name in another letter case (`Folder` on table `folder`, `Folder.query().leftJoin('Parent')`) declared the aliases `$folder$` and `$Folder$`, one name to SQLite (and to SQL Server or MySQL with case-insensitive names), so the statement failed. A table named exactly like its model declared `$Folder$` twice and failed on every database. The query's own alias now steps aside to `$folder_1$` when a join of the query already uses its name in any letter case. An alias set with `setAlias()` is kept as given.
