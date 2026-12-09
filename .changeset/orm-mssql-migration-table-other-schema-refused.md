---
"@spinajs/orm-mssql": patch
---

On a connection with `Options.Schema`, migrations and `status({ readOnly: true })` (the boot guard) refuse with an `OrmException` naming both schemas when the migration table sits only in another schema, instead of creating a second, empty history in `Options.Schema` and running every migration again. Move the table and its `_lock` table first (`ALTER SCHEMA [app] TRANSFER [dbo].[spinajs_migration]`) or remove `Options.Schema`. The driver registers the new, exported `MsSqlMigrationService` over `DefaultMigrationService`; a connection's own `Migration.Service` is not replaced, and a connection without `Options.Schema` sends no extra query.
