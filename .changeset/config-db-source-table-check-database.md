---
"@spinajs/configuration-db-source": patch
---

When `DbConfig`'s connection sets `Options.Database`, the bootstrapper's check for the `configuration` table now asks `tableInfo(table, Database)`, the call the Orm makes to reflect the model, in the database its queries use, instead of an unqualified `schema().tableExists(table)`. On SQLite with `Database` naming an attached database, a table only in that database was reported missing, so exposed options were silently never persisted or watched; a table only in `main` was reported present and the sweep failed on the attached database. A connection without `Database` runs the same `tableExists(table)` check as before, on every driver. With `Database` set, PostgreSQL's check reads `Options.Schema` (default `public`) instead of `current_schema()`, and MSSQL's with `Options.Schema` set reads that schema only, as the model reflection does.
