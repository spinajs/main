---
"@spinajs/orm": minor
---

A `ModelHook` can name columns it stores itself: the new optional `heldColumns(ctx)`. The row statement of `update()`, `archive()` and the updates of `save()` leaves them out, and they still count as a change: the update hooks run and `@UpdatedAt` is stamped. When nothing else is left to write, the row still gets its UPDATE, so the tenancy and authorization middlewares and the `@Version` check see the write: it moves `@Version`, or else sets one held column to itself. When the UPDATE wrote no row, or a later before hook undid the change and none was sent, `afterUpdate` of the hooks that hold a column of it is skipped, the held columns still count as changed and `save()` does not count the row in `Updated`. When an after hook throws, the held columns count as changed again, so a retry stores them. Inserts and bulk writes are not affected, and nothing changes for a hook without `heldColumns`.
