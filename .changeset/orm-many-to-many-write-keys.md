---
"@spinajs/orm": patch
---

`save()`, `update()` and `sync()` of a `@HasManyToMany` that sets `sourceModelPKey` or `targetModelPKey` to a column other than the primary key write, compare and delete junction rows by that column, the one reads join on. They used the primary key, so the links they wrote were not found by a read and existing links were not matched. Links that such a relation wrote before hold primary keys and need a data correction; other relations are unchanged. A member without a value in that column is refused with `OrmException`.
