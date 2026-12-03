---
"@spinajs/orm": major
---

An upsert keeps a stored row's creation time and stamps its update time. `insert(InsertBehaviour.InsertOrUpdate)`, on a model and through the static `Model.insert()`, wrote the `@CreatedAt` column the constructor stamps with now over the stored creation time on a conflict, and the model's `NULL` over the stored `@UpdatedAt`. The conflict clause now leaves the `@CreatedAt` column out and sets the `@UpdatedAt` column to now (`DateTime.utc()`, through the column's converter, as `update()` writes it) when it updates another column, also when the values equal the stored ones. A model that writes nothing but its key and timestamps now leaves the conflicting row as it is: `RowsAffected` 0, and no `RETURNING` row on PostgreSQL and SQLite. VALUES is unchanged, so a new row is written as before. An upsert over a soft-deleted row still restores it: the model's `@SoftDelete()` column holds `null`. `OnDuplicateQueryBuilder.update()` takes a list that mixes column names and `RawQuery` entries (`Array<string | RawQuery>`); existing calls compile unchanged.

Major, by the practice of #1417: a call that ran and wrote the wrong data now writes something else. See `docs/upgrading/4.0.md`, "Upserts keep the creation time and stamp the update time".
