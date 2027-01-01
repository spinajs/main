---
"@spinajs/orm-sql": minor
"@spinajs/orm-sqlite": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

A driver that extends `SqlDriver` and has no table clone or no scheduled events registers nothing for them any more. `SqlDriver` registers the new `UnsupportedTableCloneCompiler` and the existing `UnsupportedEventQueryCompiler` and `UnsupportedDropEventQueryCompiler`, which throw `MethodNotImplemented` with the name of the driver. A driver that registers its own class after `super.resolve()` works as before. A dialect that names the table of an index in another way overrides the protected `_table()` of `SqlIndexQueryCompiler`.
