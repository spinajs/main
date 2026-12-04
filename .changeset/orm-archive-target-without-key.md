---
"@spinajs/orm": major
---

`archive()` throws `OrmException` (`update of relation <name> of <Model> needs the owner's key value (<foreign key>)`) before the statement, and before it sets `@Archived`, when a belongs-to holds a target without its join-column value: an unsaved owner, or a target whose join column is `null`. It writes every column, so it used to overwrite the stored foreign key with `NULL`. A detach through `attach(null)` still writes `NULL`.

Major: a call that resolved now throws (#1434, #1464, #1473, #1477).
