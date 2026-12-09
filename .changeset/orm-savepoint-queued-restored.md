---
"@spinajs/orm": patch
---

A savepoint that rolls back while `afterCommit` callbacks are queued in its transaction rejects with its own error again, rolls back its work and drops only the callbacks queued inside it. A merge had dropped this part of the savepoint code: such a rollback threw `ReferenceError: queued is not defined`, sent no `ROLLBACK TO`, and kept the savepoint's callbacks; a savepoint's end statement could also run beside a late statement of its own path. `@spinajs/orm` did not type-check.
