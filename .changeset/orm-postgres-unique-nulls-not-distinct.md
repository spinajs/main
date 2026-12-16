---
'@spinajs/orm': patch
'@spinajs/orm-postgres': patch
---

A model upsert (`insert(InsertBehaviour.InsertOrUpdate)`, instance or static) that carries `NULL` in a member of a PostgreSQL 15+ `UNIQUE NULLS NOT DISTINCT` index now conflicts on that index. Before, a `NULL` member counted as not carried, so the upsert targeted the key and failed with 23505 on the row it conflicted with. The PostgreSQL `tableInfo()` now names those indexes in the new optional `IColumnDescriptor.NullsNotDistinct`, and only for them does a `NULL` member count as carried. Older servers report none.
