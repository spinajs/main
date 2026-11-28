---
"@spinajs/orm-mssql": patch
---

`tableInfo()`, `tableIndexes()` and `tableForeignKeys()` read the database they are given. With another database of the server than the connection's own they read that database's catalog views (`[<database>].INFORMATION_SCHEMA.COLUMNS`, `[<database>].sys.indexes`, ...) instead of the connection's: `tableInfo()` answered `null` and the other two returned the connection database's indexes and keys. A database that does not exist reads as a missing table (`null`, `[]`); a database name that contains a backtick is refused with `InvalidArgument`. Without a database, or with the connection's own, the statements are unchanged.
