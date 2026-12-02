---
"@spinajs/orm": patch
---

`populate()` of a has-many, many-to-many or metadata relation whose owner has no join value (its relation source column is `null` or `undefined`: a model never saved, or a saved one whose non-key source column is NULL) resolves with an empty list and sends no statement. Before, it queried `<foreign key> IS NULL` and loaded every row of the table that belongs to no owner as the owner's members, which a later `sync()` or `save()` then treated as its own; an `undefined` join value threw `value cannot be undefined`. The key `0` and the value `''` are join values; belongs-to and the batched query `populate()` are unchanged.
