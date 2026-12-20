---
"@spinajs/orm": minor
---

A `ModelHook` can name columns it stores itself: the new optional `heldColumns(ctx)`. The row statement of `update()`, `archive()` and the updates of `save()` leaves them out, and they still count as a change: the update hooks run and `@UpdatedAt` is stamped. When nothing else is left to write, no statement is sent, `@Version` does not move, the instance reads clean, `update()` resolves `{ RowsAffected: 1, LastInsertId: 0 }` and `save()` counts the row in `Updated`. Without a statement, query middlewares on the row and the `@Version` check do not see the write. When an after hook throws, the held columns count as changed again, so a retry stores them. Inserts and bulk writes are not affected, and nothing changes for a hook without `heldColumns`.
