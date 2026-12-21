---
"@spinajs/orm-sqlite": patch
---

`schema().tableInfo()` reports `UniqueConstraints`, as the PostgreSQL and SQL Server drivers do: the names of the unique indexes of a column that an upsert can target, composite ones included, but not the primary key's, a partial index or one with an expression part. `insert(InsertBehaviour.InsertOrUpdate)` of a model without its key now updates the row with the same composite unique key; it failed with `UNIQUE constraint failed`.

Behaviour that changes for a model whose table has a composite unique index, as on PostgreSQL and SQL Server:

- the static `Model.insert({ Id, ... }, InsertOrUpdate)` conflicts on that index when the row carries all its columns, not on `Id`. With a unique index on `(A, B)`, `Model.insert({ Id: 1, A, B: 'new' }, InsertOrUpdate)` for an `Id` that exists used to update that row and now fails with `UNIQUE constraint failed: <table>.Id`;
- `getOrNew()` also filters by the columns of the index;
- `@PersonalData` of `@spinajs/privacy` refuses, at load, a constant erased value on a column of the index.
