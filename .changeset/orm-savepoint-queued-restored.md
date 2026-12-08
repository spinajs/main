---
"@spinajs/orm": patch
---

A savepoint that rolls back while `afterCommit` callbacks are queued in its transaction rejects with its own error, rolls back its work and drops only the callbacks queued inside it.
