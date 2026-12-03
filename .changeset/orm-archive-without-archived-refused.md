---
"@spinajs/orm": patch
---

`archive()` of a model without `@Archived()` throws `OrmException` (`archive() of <Model>: the model declares no @Archived() column`) before any hook or query; it used to write the whole row, bump its version and, on a soft-deleted instance, restore the row. `archive()` no longer writes the `@SoftDelete` column, so archiving a soft-deleted `@Archived()` model leaves it deleted.
