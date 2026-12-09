---
'@spinajs/orm-mssql': patch
---

A model upsert (`Model.insert(row, InsertBehaviour.InsertOrUpdate)`) on SQL Server merges on the unique index the row carries in full. `tableInfo()` flagged each column of a composite `UNIQUE (TenantId, Code)` `Unique` on its own, so a row that carried only `Code` merged `ON (target.[Code] = source.[Code])` and overwrote the row of another tenant with the same `Code`; a `UNIQUE (TenantId, Id)` made the upsert merge on `TenantId` alone and overwrite any row of the tenant; and a column of a `CREATE UNIQUE INDEX` was no target, so the upsert merged on the key and failed with error 2601. `tableInfo()` now fills `IColumnDescriptor.UniqueConstraints` from `sys.indexes`: unique constraints and unique indexes, key columns only, not the primary key, a filtered index or a disabled one. `Unique` is unchanged.
