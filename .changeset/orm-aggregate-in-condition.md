---
"@spinajs/orm": major
"@spinajs/orm-sql": patch
---

`whereIn()`, `whereNotIn()` and the `in` operator of `where()` on an aggregate column compile into `HAVING`, with the column unqualified, as every other condition on an aggregate column does. `InStatement` and `InQueryStatement` had no `IsAggregate`, so such a condition compiled into `WHERE`. An `orWhere()` joining one to a `WHERE` condition now throws at the call, and one inside a where group throws when the query compiles. A `Lazy` where callback that adds one throws, as it does for an aggregate comparison. New public getters: `InStatement.IsAggregate`, `InQueryStatement.IsAggregate`.
