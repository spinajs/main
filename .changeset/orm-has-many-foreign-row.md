---
"@spinajs/orm": patch
---

`update()` and `sync()` of a has-many list no longer overwrite and move a row of another owner when a new member carries that row's key: they throw `OrmException` and write nothing.
