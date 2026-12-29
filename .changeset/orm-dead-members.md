---
"@spinajs/orm": major
---

Members that nothing used are removed.

Migration:

- `_descriptor(model)` becomes `extractModelDescriptor(model)`.
- `DefaultMigrationService.applied()` becomes `status(units)`, filtered by `applied`; `(await resolveMigrationTool()).Runner.status()` needs no units. It reports the registered migrations, not a row whose migration class is gone. `npx spinajs migrate-status` prints the same.
- The key `DefaultConnection` in an entry of `db.Connections` (`IDriverOptions`) had no effect; name the connection in `db.DefaultConnection`. A configuration that still has it boots, and the key is ignored; an object typed as `IDriverOptions` gets a compile error until the key goes.
- `SelectQueryBuilderC` was an empty subclass; use `SelectQueryBuilder`.
- `SingleRelation.Orm` (protected): inject or resolve `Orm`.
- `IIdentityMap` and `IdentityMap` keep `get` and `add`: `has(model, pk)` becomes `get(model, pk) !== undefined`; `Size` and `clear()` have no replacement, make a new map.
- `SubjectSet.IsEmpty` becomes `Junctions.length === 0 && Orphans.length === 0 && Subjects.every((s) => s.Operation === SubjectOperation.None)`.
- `filterSchema()` and `filterColumns()` leave the type `IModelStatic`; `@spinajs/orm-http` declares them on `ModelBase`.
- Without a replacement, because they had no effect: `comment()` and `charset()` of `TableQueryBuilder` (the ones of a column stay), `JoinQueryCompiler`, `ITransaction`, `SCHEMA_SYMBOL` (the one of `@spinajs/validation` stays), `PartialModel`, `NonFunctionPropertyNames`.
