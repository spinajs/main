---
"@spinajs/orm": patch
"@spinajs/orm-sql": patch
---

A `@BelongsTo` that names its own column of the target (`@BelongsTo(User, 'user_uuid', 'Uuid')`) stores that column when a model is given as the value: `Order.insert({ Owner: user })`, `Order.update({ Owner: user })`, `new Order({ user_uuid: user })` and `fill()` wrote the target's primary key instead. `where({ Owner: user })` compares the same column, and refuses a model that has no value in it. A model with a binary `@Uuid()` key now finds its rows in `where()`; it matched none. Rows already stored keep the wrong key: compare the foreign key column with the target's column and correct them.
