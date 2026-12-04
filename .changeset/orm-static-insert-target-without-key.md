---
"@spinajs/orm": major
---

The static `Model.insert(model)` and `Model.insert([models])`, and so `insertModel()`, throw `OrmException` (`insert of relation <name> of <Model> needs the owner's key value (<foreign key>)`) before the statement when a model's belongs-to holds a target without its join-column value: an unsaved owner, or a target whose join column is `null`. They used to insert the row with the foreign key `NULL`. An array is checked before any element gets a generated key or a version. Plain objects are not checked.

Major: a call that resolved now throws (#1434, #1464, #1473, #1477).
