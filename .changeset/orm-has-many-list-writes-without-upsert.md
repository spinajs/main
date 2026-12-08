---
"@spinajs/orm": minor
---

`update()` and `sync()` of a has-many relation list write a loaded member that changed with an update of its changed columns, and a new member without a key value with a plain insert, instead of an upsert of every changed member. Inside a tenant `@spinajs/tenancy-orm` refused that upsert, so `add()` followed by `update()` could not write a child there. A new member that carries a key value is still upserted. A loaded member whose row was deleted since it was loaded is no longer written again.
