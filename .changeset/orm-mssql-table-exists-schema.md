---
"@spinajs/orm-mssql": patch
---

With `Options.Schema` set, `tableExists()` looks only in that schema, as the ORM's queries do. It searched every schema of the database, so on a connection with `Schema: 'app'` a table that exists only in `dbo` answered `true`, and the migration storage, the migration lock status, the configuration source, audit and authz then queried `[app].[<table>]` and failed with "Invalid object name". Without a schema the statement is unchanged.
