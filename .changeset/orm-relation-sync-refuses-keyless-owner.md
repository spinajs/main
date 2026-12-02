---
"@spinajs/orm": major
---

`sync()` of a has-many or many-to-many relation, `save()` of a removed many-to-many member and a metadata relation's `delete(key)` throw `OrmException` before any statement when the owner has no value in the relation's source column (a model never saved has the key `null`). They used to send `DELETE … WHERE <foreign key> IS NULL` (for a `@SoftDelete` target the stamp `UPDATE … WHERE <foreign key> IS NULL`), which deleted or stamped every row of that table belonging to no owner, and resolved. `0` and `''` are keys.

Major: a call that resolved now throws (#1359, #1395, #1434).
