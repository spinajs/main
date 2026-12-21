---
"@spinajs/orm": minor
---

Behaviour change: `afterInsert`, `afterUpdate` and `afterDelete` run only for a row its statement wrote. A write whose statement the driver counted as 0 rows (the key names no row, a tenancy or authorization middleware narrowed it to other rows, `InsertOrIgnore` hit a duplicate, an upsert left the row as it was) and an update a before hook emptied, so no statement went out, run the before hooks and no after hook. A driver result without a count runs the after hooks as before, except those of hooks that hold a column. `afterLoad` and `afterBulk` are not affected. A hook that pairs state between its before and after hook must reset it in the before hook.
