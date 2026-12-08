---
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

`schema().cloneTable()` throws `MethodNotImplemented('table clone is not supported on postgres')` / `('... on mssql')` when it compiles, shallow or deep. Neither driver registered a `TableCloneQueryCompiler`, so a clone failed with a DI or `TypeError` naming no feature. New exported classes: `PostgresTableCloneQueryCompiler`, `MsSqlTableCloneQueryCompiler`.
