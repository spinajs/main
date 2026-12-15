---
"@spinajs/orm": patch
"@spinajs/orm-sql": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": patch
---

`RecursiveQueryCompiler` and `GroupByQueryCompiler` are deprecated (removed in 5.0) and no longer registered: nothing ever resolved them, because the `@spinajs/orm-sql` select compiler mixes in `SqlWithRecursiveCompiler` and `SqlGroupByCompiler`, so a subclass registered under either token changed nothing. The MySQL, PostgreSQL and SQLite drivers drop their `register(SqlWithRecursiveCompiler).as(RecursiveQueryCompiler)` line and `SqlDriver` its `register(SqlGroupByCompiler).as(GroupByQueryCompiler)` line; compiled SQL does not change. To customise a recursive query or `GROUP BY`, extend the dialect's select compiler, override `recursive(builder)` or `group(builder)`, and register it `.as(SelectQueryCompiler)`.
