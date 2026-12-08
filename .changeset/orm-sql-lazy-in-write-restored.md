---
"@spinajs/orm-sql": patch
---

A `Lazy` condition in an update or a delete compiles again instead of throwing `TypeError: Cannot read properties of undefined (reading 'Container')`. The merge of `v4` into #1676 dropped the check in `SqlLazyQueryStatement.build()` that sends a `Lazy` of a write to its where group; it is restored as it was before that merge.
