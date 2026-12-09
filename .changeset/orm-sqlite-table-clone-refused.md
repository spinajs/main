---
"@spinajs/orm-sqlite": patch
---

`schema().cloneTable()` on SQLite throws `MethodNotImplemented('table clone is not supported on sqlite')` instead of a `TypeError` from resolving an unregistered compiler. The new `SqliteTableCloneQueryCompiler` is registered as `TableCloneQueryCompiler`; SQLite has no `CREATE TABLE ... LIKE`, and a `CREATE TABLE ... AS SELECT` copy would lose keys, constraints and defaults, so both shallow and deep clones are refused.
