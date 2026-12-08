---
"@spinajs/orm-mssql": patch
---

With `Options.Schema` set, `tableExists()` looks only in that schema, as the ORM's queries do. It searched every schema of the database, so on a connection with `Schema: 'app'` a table that exists only in `dbo` answered `true`, and the migration storage, the migration lock status, the configuration source, audit and authz then queried `[app].[<table>]` and failed with "Invalid object name". Without a schema the statement is unchanged. If a connection sets `Options.Schema` while some of its tables still sit in another schema (for example the migration table, created before the option was set), that setup failed with "Invalid object name"; after this version those tables count as absent: the migration service creates its tables in `Options.Schema` and treats every migration as pending. Move such tables first (`ALTER SCHEMA app TRANSFER dbo.<table>`), or remove `Options.Schema`.
