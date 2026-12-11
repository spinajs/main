---
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

An insert of a model whose only column is a key the database generates, without a key value, inserts a row instead of throwing `InvalidArgument: invalid column count`. It compiles `INSERT INTO t DEFAULT VALUES` on SQLite, PostgreSQL and MSSQL, and `INSERT INTO t () VALUES ()` on MySQL (`isKeyOnlyRow()`, `keyOnlyColumns()` and `keyOnlyValues()` of `SqlInsertQueryCompiler`). Two or more such rows in one insert throw `InvalidArgument` naming the table; an insert without a column of any other model is still refused.
