---
'@spinajs/orm': patch
---

The write hints of an instance `update()` and of the updates and junction updates of `save()` carry the owner key a belongs-to was re-pointed to through its relation, the value the statement writes, instead of the old value its foreign-key column still held.
