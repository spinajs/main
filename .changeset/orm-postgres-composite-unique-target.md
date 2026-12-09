---
'@spinajs/orm': patch
'@spinajs/orm-postgres': patch
---

A model upsert (`insert(InsertBehaviour.InsertOrUpdate)`, instance or static) on a PostgreSQL table with a composite `UNIQUE (TenantId, Code)` conflicts on that constraint as a whole. `tableInfo()` flags every column of the constraint `Unique`, so a row carrying both columns counted as carrying two unique columns and took the untargeted form, `ON CONFLICT ("Id","TenantId","Code")`, which matches no constraint: every such upsert, of a new row too, failed with 42P10. `tableInfo()` now also names the `UNIQUE` constraints of each column in the new optional `IColumnDescriptor.UniqueConstraints`, and the upsert target is the one constraint the row carries in full (`ON CONFLICT ("TenantId","Code")`), else the key. `Unique` is unchanged, so `getOrNew()` / `getOrCreate()` still look a row up by every column of the constraint.
