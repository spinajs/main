---
"@spinajs/orm": major
---

An upsert of a model updates only the properties the caller set. The constructor fills every column from its column default, and `insert(InsertBehaviour.InsertOrUpdate)`, on a model and through the static `Model.insert()` of a model, wrote those defaults over a stored row on a conflict: `new Item({ Id: 1, Name: 'y' })` turned a stored `(1, 'x', 'n', 3)` into `(1, 'y', 'd', 7)`. The conflict clause now leaves out a column that still holds the default its constructor filled in; the row becomes `(1, 'y', 'n', 3)`. A column counts as set when it is in the constructor's data or a `hydrate()` with a value other than `undefined`, when a relation sets it, or when it holds another value than the default; an assignment of the very value the default gave is not seen. A model loaded from the database, refreshed with `refresh()` or made by `clone()` counts every column it holds as set. A new row still gets the defaults through VALUES, and the `@SoftDelete()` column stays in the clause, so an upsert still restores a soft-deleted row. New: `ModelBase.defaultedColumns()` lists the columns left at their default.

What else an application sees on a conflict: a property passed as `undefined` (a partial DTO) keeps the stored value; a non-key `@Uuid()` column is no longer regenerated over the stored one; a model that sets nothing but its key leaves the row as it is (DO NOTHING, `RowsAffected` 0, no `RETURNING` row on PostgreSQL and SQLite).

Major, by the practice of #1417: a call that ran and wrote the wrong data now writes something else. See `docs/upgrading/4.0.md`, "Upserts write only the properties the caller set".
