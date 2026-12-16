---
"@spinajs/orm": patch
---

`@spinajs/orm` builds again: a statement routed through `withSessionSettings()` finds the transaction it runs in or waits for through `TransactionInScope`, as `transaction()` and `afterCommit()` already do. A merge had left the removed `_joinedTransaction()` helper in place there.
