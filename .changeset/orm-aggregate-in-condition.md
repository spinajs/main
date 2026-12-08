---
"@spinajs/orm": major
"@spinajs/orm-sql": patch
---

`whereIn()`, `whereNotIn()` and the `in` operator of `where()` on an aggregate column compile into `HAVING`, with the column unqualified, as every other condition on an aggregate column does. `InStatement` and `InQueryStatement` had no `IsAggregate`, so such a condition compiled into `WHERE`. An `orWhere()` joining one to a `WHERE` condition now throws at the call, and one inside a where group throws when the query compiles. A `Lazy` where callback that adds one throws, on a select and on an update or a delete, as it does for an aggregate comparison. An update or a delete with any condition on an aggregate column throws `InvalidArgument` instead of dropping it from its `WHERE`. An empty `whereIn()` on an aggregate column compiles to `1 = 0` in `HAVING`. New public getters: `InStatement.IsAggregate`, `InQueryStatement.IsAggregate`.
