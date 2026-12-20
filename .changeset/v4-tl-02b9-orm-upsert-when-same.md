---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-sqlite": minor
"@spinajs/orm-mysql": minor
"@spinajs/orm-mssql": minor
---

`onDuplicate().whenSame(column)` updates a conflicting row only when it holds the value the insert writes in `column`; a row with another value keeps every column and is still returned or reported. PostgreSQL, PGlite, SQLite, MySQL and SQL Server compile it per column, and each declares it with `supportedFeatures().upsertGuard`.
