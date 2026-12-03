---
"@spinajs/orm": minor
---

`update()` and `sync()` of a has-many relation list write a new member with a plain insert and a loaded member with an update of its changed columns, instead of an upsert of every changed member. Inside a tenant `@spinajs/tenancy-orm` refused that upsert, so `add()` followed by `update()` could not write a child there. A new member that carries the key of an existing row now fails with `UniqueViolation` instead of overwriting the row; load the row and add it to move it to the owner.
