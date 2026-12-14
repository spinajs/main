---
"@spinajs/orm": major
"@spinajs/orm-sqlite": major
---

`insert()` and `save()` write a model's own key when a `@HasManyToMany` or `@HasMany` names a column of the other table with the same name (a many-to-many's `targetModelPKey` `Id`). Before, the key was left out: a model whose only column is its key threw `InvalidArgument: invalid column count` on SQLite, and any other model got a generated key instead of the one it was given. Only the columns a `@BelongsTo` or a recursive relation writes are flagged `IsForeignKey` and left to the relation; the new `relationKeyColumns(descriptor)` returns them. See "insert() writes the key of a model with a many-to-many" in docs/upgrading/4.0.md.
