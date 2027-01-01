---
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

`schema().cloneTable()` throws `MethodNotImplemented('orm-driver-postgres has no table clone')` / `('orm-driver-mssql has no table clone')` when it compiles, shallow or deep. Neither driver registered a `TableCloneQueryCompiler`, so a clone failed with `TypeError: ... compile is not a function`, naming no feature.
