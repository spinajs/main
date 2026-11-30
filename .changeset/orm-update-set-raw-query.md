---
"@spinajs/orm-sql": patch
"@spinajs/orm": patch
---

A `RawQuery` given as an update value (on the query builder: `driver.update().in(t).update({ Counter: RawQuery.create('Counter + ?', [n]) })`, and through `Model.update()` / `model.update()` for a column without a converter) is written as `column = <its SQL>` with its bindings in place, before the WHERE bindings. Before, the object itself was bound: SQLite failed with `SQLITE_RANGE`, and the other drivers received an object as a parameter. After a model write (`update()`, `save()`), a property that held a `RawQuery` holds `undefined` and the model is clean: the stored value is unknown until `refresh()`, and the next `update()` or `save()` no longer runs the expression again.
