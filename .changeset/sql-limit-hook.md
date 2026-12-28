---
"@spinajs/orm-sql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": patch
---

`SqlLimitQueryCompiler` has a protected method `offsetWithoutLimit()`, the text before `OFFSET` in a query with `skip()` and no `take()`. A custom dialect overrides this one method, not the whole `compile()`; the PostgreSQL and SQLite compilers do the same. The SQL of every engine stays as it was.
