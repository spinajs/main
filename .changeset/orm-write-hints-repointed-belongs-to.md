---
'@spinajs/orm': patch
---

The write hints of an instance `update()` carry the owner key a belongs-to was re-pointed to through its relation, the value the statement writes, instead of the old value its foreign-key column still held. `save()` takes the same rule, which matters when a row hook re-points a relation.
