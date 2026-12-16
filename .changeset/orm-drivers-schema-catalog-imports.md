---
"@spinajs/orm-sqlite": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-mssql": patch
---

The SQLite, MySQL and SQL Server drivers build and load again: merges after #2289 dropped the imports of `SchemaExistsCompiler`, `TablesInCompiler`, their query builders and the drivers' own `SchemaExists`/`TablesIn` compilers (and, on SQLite, `TableCloneQueryCompiler`, `CloneTableQueryBuilder` and `MethodNotImplemented`) while the code using them stayed. Importing `@spinajs/orm-sqlite` failed with "TableCloneQueryCompiler is not defined".
