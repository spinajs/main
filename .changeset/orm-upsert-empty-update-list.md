---
"@spinajs/orm-sql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

An upsert with an empty update list (`onDuplicate(k).update([])`, or `insert(InsertBehaviour.InsertOrUpdate)` of a model with only key columns) keeps a conflicting row as it is and inserts a new one, as on SQLite. It used to compile an empty update clause, a syntax error: `ON DUPLICATE KEY UPDATE` with nothing after it on MySQL, `DO UPDATE SET ` on PostgreSQL, `WHEN MATCHED THEN UPDATE SET ` on MSSQL. PostgreSQL now compiles `ON CONFLICT (<target>) DO NOTHING`, MSSQL a `MERGE` without its `WHEN MATCHED` branch, and MySQL (through the shared `SqlOnDuplicateQueryCompiler` of `@spinajs/orm-sql`) `ON DUPLICATE KEY UPDATE` with the conflict column set to itself, never `INSERT IGNORE`, which would also turn the row's other errors into warnings. A non-empty update list compiles as before.

Patch: every statement that changes used to fail with a syntax error.
