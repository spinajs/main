---
"@spinajs/orm": major
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-mssql": patch
---

`whereBetween()`, `whereNotBetween()`, `whereInSet()`, `whereNotInSet()`, `whereStartsWith()` and `whereExactly()` on an aggregate column compile into `HAVING`, with the column unqualified, as every other condition on one does; they compiled into `WHERE` and escaped the OR-across-clauses, where-group and update/delete refusals. New public getters: `IsAggregate` on `BetweenStatement`, `InSetStatement`, `StartsWithStatement` and `ExactlyStatement`; the last three take the model as an optional last constructor argument.
