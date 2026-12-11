---
"@spinajs/orm": patch
---

A statement, or a nested `transaction()`, that reaches the driver while its transaction's `COMMIT` or `ROLLBACK` is in flight now waits until the transaction ended, then runs outside it as before. Before, it ran at once on a connection of its own: a write that committed on its own while the `ROLLBACK` was still in flight queued its `afterCommit` callbacks on the rolling-back transaction, which dropped them (a revoked token or key was then not published).
