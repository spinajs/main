---
"@spinajs/orm": patch
---

An `alterTable()` without `rename()` inside a transaction no longer throws `Cannot read properties of undefined (reading 'toLowerCase')`: it records its one table in `writtenTables()`, and with `rename()` both names. Every migration that altered a table in a migration transaction failed with that error. An `index()` drop without `table()` (SQLite and PostgreSQL drop an index by its name) threw the same way inside a transaction; it now records `'all'`, in `writtenTables()` and in a migration run's touched models.
