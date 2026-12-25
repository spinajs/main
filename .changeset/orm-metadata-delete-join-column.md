---
"@spinajs/orm": patch
---

`MetadataRelation.delete(key)` of a relation with its own `primaryKey` option deletes the owner's entry. It compared the foreign key with the owner's primary key and could delete the entry of another owner.
