---
"@spinajs/orm": patch
---

`@spinajs/orm` builds again: every statement routed through `withSessionSettings()` used the removed `_joinedTransaction()`; it now follows `TransactionInScope`, so a statement issued while its transaction's COMMIT or ROLLBACK is in flight still waits for that end. `canStreamNatively()` again opens a deferred connection before it answers. Both were lost in the merge of #2044.
