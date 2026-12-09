---
"@spinajs/orm": patch
---

A rolled-back savepoint drops only the `afterCommit` callbacks queued inside it. Before, it cut the list at the length it had when the savepoint began, so a callback queued meanwhile by code running beside the savepoint in the same transaction was dropped too, and never ran after the commit (for example the change publish of an authz scope cleanup whose write committed). The callbacks of a released savepoint are dropped when its enclosing savepoint rolls back.
