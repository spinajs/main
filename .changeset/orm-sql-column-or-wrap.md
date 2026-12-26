---
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": patch
---

`@spinajs/orm-sql` exports `columnOrWrapSql(container, quoter, column, tableAlias, isAggregate?)`, which writes a column that may be wrapped, for example in `DATE(...)`. The shared where, range, `IN` and column comparison statements and the PostgreSQL session setting statement use it instead of five copies of the same choice. The SQL is the same.
