---
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": major
"@spinajs/orm-sqlite": major
---

PostgreSQL and SQLite share one upsert compiler, `SqlOnConflictQueryCompiler` of `@spinajs/orm-sql`. `PostgresOnDuplicateQueryCompiler` and `SqliteOnDuplicateQueryCompiler` are removed: a class that extends one of them extends `SqlOnConflictQueryCompiler` instead. The SQL of PostgreSQL stays as it was. On SQLite the upsert does the same, but its text changes: `ON CONFLICT (` with a space, `EXCLUDED` in capitals and no semicolon at the end. A test that compares this text needs the new one.
