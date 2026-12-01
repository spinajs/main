---
"@spinajs/compiler": patch
---

`ORM101` treats every member that `Relation` or `SingleRelation` declares itself as needing no populate, read from the classes instead of a list of names. `relation.update()` and `relation.junction()` in a loop are no longer reported; a read of the rows (`Value`, `length`, iteration) still is.
