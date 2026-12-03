---
"@spinajs/orm": major
---

`model.insert()` and `model.update()` throw `OrmException` (`<insert | update> of relation <name> of <Model> needs the owner's key value (<foreign key>)`) before the statement when a belongs-to relation holds a target without its join-column value: an unsaved owner, or a target whose join column is `null`. They used to write the foreign key `NULL`: `update()` of a loaded model cleared its stored link, and `insert()` stored a child of no owner. `save()` refuses the same since #1477. `SingleRelation.set()` and `insertOrUpdate()` throw the same way, through `update()` and `insert()`. A detach through `attach(null)`, or a cleared relation, still writes `NULL`.

Major: a call that resolved now throws (#1359, #1395, #1434, #1464, #1473, #1477).
