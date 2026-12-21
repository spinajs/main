---
"@spinajs/orm": patch
---

`destroy()` of an instance whose primary key has several columns deletes its row (or stamps it on a `@SoftDelete` model). Before, it threw `OrmException: composite primary key of <Model> needs an array in key order`, because the key was read as a list of keys.
