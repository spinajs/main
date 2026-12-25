---
"@spinajs/orm": patch
---

The static `insert()` and `update()` store the key of a model given in the foreign key column of a `@BelongsTo` in a plain object (`Order.insert({ user_id: user })`), as `fill()` and `where()` read it. Before, the column got the text `[object Object]` or the statement failed. A model without a key value is refused with `OrmException`.
