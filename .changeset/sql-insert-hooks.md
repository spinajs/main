---
"@spinajs/orm-sql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": patch
---

`SqlInsertQueryCompiler` has two more protected methods for a custom dialect: `returning()` writes the `RETURNING` clause, and `omittedValue(column)` writes the value of a column that one row leaves out (`DEFAULT`). The PostgreSQL and SQLite compilers use them. On SQLite, an insert of several rows where one row leaves out a `NOT NULL` column with an expression default now fails with an error that names the reason ("sqlite has no DEFAULT inside VALUES"), not with "value column ... cannot be null".
