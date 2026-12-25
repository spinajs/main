---
"@spinajs/orm-mssql": patch
---

A SQL Server connection without `Database` fails with an error that names the missing option. `connect()` no longer sends `USE`: the pool logs in to the configured database.
