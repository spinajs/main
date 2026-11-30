---
"@spinajs/orm": major
---

`insertOrUpdate()` takes `0` and `''` as keys. It chose `update()` only for a truthy `PrimaryKeyValue`, so a model with an `assigned` key `0`, or a text key `''`, inserted: the insert failed on the unique key when the row existed, and inserted a second row when it did not. A composite key with a `null` or `undefined` part sent `UPDATE … WHERE … IS NULL`, which matched nothing. Now `update()` is chosen when every key column holds a key that `insert()` would write as it is. A `0` in an `AUTO_INCREMENT` column, an empty `uuid` key and an empty `assigned` key still go to `insert()`, which generates or refuses them.

Major: a call that inserted (or failed on the unique key) now updates, and a call that updated nothing now inserts.
