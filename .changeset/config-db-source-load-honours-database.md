---
"@spinajs/configuration-db-source": patch
---

`ConfiguratioDbSource` now checks for and reads the `configuration` table in the connection's `Options.Database`, where `DbConfig` and the bootstrapper write: the check asks `tableInfo(table, Database)` and the select is qualified with `Database`. On SQLite with `Database` naming an attached database, the source loaded the rows of `main`'s table when there was one (values the package never wrote) and nothing, with a "table not exists" warning, when only the attached database held it. Now it loads the attached database's rows, and a table only in `main` logs that warning and loads nothing. A connection without `Database` runs the same statements as before. On MySQL and MSSQL the select names the database the connection already uses; on PostgreSQL the select is unchanged and the check reads `Options.Schema` (default `public`) instead of `current_schema()`, as the Orm's model reflection does.
