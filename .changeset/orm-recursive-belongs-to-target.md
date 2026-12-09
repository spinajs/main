---
'@spinajs/orm': patch
---

`insert()`, `update()`, `archive()` and the static `insert()` check a `@Recursive()` belongs-to that holds a target without its key only when its raw foreign-key column holds no value. When the column holds a value, that column is what is written and the write is no longer refused.
