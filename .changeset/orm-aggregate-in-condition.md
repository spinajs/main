---
"@spinajs/orm": major
"@spinajs/orm-sql": patch
"@spinajs/orm-mssql": patch
---

`whereIn()`, `whereNotIn()` and the `in` operator of `where()` on an aggregate column compile into `HAVING`, with the column unqualified, as every other condition on an aggregate column does. `InStatement` and `InQueryStatement` had no `IsAggregate`, so such a condition compiled into `WHERE`. An `orWhere()` joining one to a `WHERE` condition now throws at the call, and one inside a where group throws when the query compiles. A `Lazy` where callback that adds one throws, on a select and on an update or a delete, as it does for an aggregate comparison. An update or a delete with a top-level `where()`, `whereIn()` or `whereNotIn()` condition on an aggregate column throws `InvalidArgument`, on every dialect: on `v4` an aggregate comparison there was dropped from the `WHERE`, so `destroy().where('Total', 10)` deleted every row. An empty `whereIn()` on an aggregate column compiles to `1 = 0` in `HAVING`. New public getters: `InStatement.IsAggregate`, `InQueryStatement.IsAggregate`.
