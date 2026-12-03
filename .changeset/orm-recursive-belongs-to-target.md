---
'@spinajs/orm': patch
---

`insert()`, `update()`, `archive()` and the static `insert()` no longer refuse a `@Recursive()` belongs-to that holds a target without its key: the raw foreign-key column is what is written.
