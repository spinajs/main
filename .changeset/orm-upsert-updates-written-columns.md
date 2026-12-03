---
"@spinajs/orm": major
---

An upsert's conflict clause updates only the columns the insert writes. `insert(InsertBehaviour.InsertOrUpdate)`, on a model and through the static `Model.insert()`, used to list every non-key column, so on a conflict a column the insert left out (a relation-managed foreign key that is `null` with its relation unset, an `undefined` property) was set to its column DEFAULT, NULL on MSSQL, over the stored value. Such a column now keeps its stored value. A written conflict-target column stays in the list, so a row found by a unique column still comes back with its key; a model that writes no column but its key leaves the conflicting row as it is. A caller's explicit `onDuplicate().update(list)` is unchanged. An upsert does not reload the row: call `refresh()` to read the stored values of the columns it left out.

Major, by the practice of #1359 and #1395: a call that ran and wrote the wrong data now writes something else. See `docs/upgrading/4.0.md`, "Upserts keep the columns the insert leaves out".
