---
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

`schema().cloneTable()` throws `MethodNotImplemented('table clone is not supported on postgres')` / `('... on mssql')` when it compiles, shallow or deep. Neither driver registered a `TableCloneQueryCompiler`, so a clone failed with `TypeError: ... compile is not a function`, naming no feature. New exported class: `PostgresTableCloneQueryCompiler` (`@spinajs/orm-postgres`).
