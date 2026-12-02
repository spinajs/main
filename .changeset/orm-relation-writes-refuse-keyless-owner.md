---
"@spinajs/orm": major
---

`update()` of a has-many, many-to-many or metadata relation, and `save()` of new links or of a changed link matched by owner and target, throw `OrmException` (`<update | insert> of relation <name> of <Owner> needs the owner's key value (<column>)`) before any statement when the owner has no key value (every model never saved has the key `null`). They used to write children and links with a `NULL` owner, take an orphan link as the owner's (so the owner's link was never written), or overwrite the value of an orphan metadata entry with the same key, and resolve. A changed link with its own key is still saved by that key. `0` and `''` are keys.

Major: a call that resolved now throws (#1359, #1395, #1434, #1464).
