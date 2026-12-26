---
"@spinajs/orm": patch
---

A loaded has-many row moved to the list of another owner is stored with the new owner. When the row still held its old owner (loaded by `order.Lines.populate()` or with `populate('Order')`), `update()`, `sync()` and `save()` of the new owner left it where it was, and a later `sync()` of the old owner deleted it. `save()` of the old owner no longer deletes or clears a row that has moved to another owner since it was loaded. When the transaction of `sync()` or `update()` of a has-many list fails, the members get back their values, change baseline and belongs-to targets, as after a failed `save()`.
