---
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": patch
"@spinajs/orm": patch
---

A `RawQuery` given as an insert value (on the query builder: `driver.insert().into(t).values({ CreatedAt: driver.now() })`, `RawQuery.create('UPPER(?)', [name])`) is written as its SQL in place of the placeholder, with its bindings in place, in every row and in the insert part of an upsert or an insert-or-ignore. Before, the object itself was bound: SQLite failed with `SQLITE_RANGE` or stored `[object Object]`, and the other drivers received an object as a parameter. `splitByDriverLimits()` counts the bindings of a raw value.
