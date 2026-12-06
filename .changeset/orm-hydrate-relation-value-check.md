---
"@spinajs/orm": major
---

`hydrate()` (and so `new Model(data)`, `update(data)` and the orm-http model arguments) refuses a relation value of the wrong shape with `InvalidArgument` naming the relation: a `@BelongsTo` takes an object or a model, a `@HasMany` or many-to-many relation an array of objects or models. A string under a has-many name used to throw a `TypeError` (a 500), and a string under a belongs-to name made the next `update()` of a loaded model write the foreign key as `NULL`. On a loaded model, a `@BelongsTo` object with data but without the target's key is refused too: `update()` used to write the foreign key as `NULL` for it. On a new model it still means a new target that `save()` inserts and links.
