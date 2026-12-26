---
"@spinajs/orm": patch
---

`whereExist()`, `whereNotExists()` and the static `Model.populate()` of a `@HasMany` with the option `primaryKey` compare the foreign key with that column instead of the model's primary key, as `query.populate()` does. The `EXISTS` of a `@HasManyToMany` with `sourceModelPKey` does the same.
