---
"@spinajs/orm": patch
"@spinajs/orm-mssql": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-sqlite": patch
---

The packages build again: the engine drivers import `ClockQueryCompiler` instead of the removed `NowExpression`, and the driver drops two unused builder imports.
