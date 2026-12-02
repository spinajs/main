---
"@spinajs/orm-mssql": patch
---

`schema().tableExists(name, database)` finds a table of another database of the server. It filtered the connection's own `INFORMATION_SCHEMA.COLUMNS` by `TABLE_CATALOG`, so a table that exists only in the other database answered `false`. Another database's view is now read as `[<database>].INFORMATION_SCHEMA.COLUMNS`, guarded by `DB_ID` in the same statement: a database that does not exist answers `false`. Without a database, or with the connection's own, the statement is unchanged.
