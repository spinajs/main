---
"@spinajs/orm-postgres": patch
"@spinajs/orm-pglite": patch
---

`orReplace()` and `InsertBehaviour.InsertOrReplace` throw `NotSupported` on PostgreSQL and PGlite. They compiled to a plain `INSERT`, which failed on a duplicate key, and dropped an `onDuplicate()` of the same insert. Use `onDuplicate().update()` or `InsertBehaviour.InsertOrUpdate`.
