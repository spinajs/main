---
"@spinajs/orm": patch
---

`OrmDriver.canStreamNatively()` opens a connection added at run time (`deferConnect()`) before it answers, as it did before a merge dropped that wait while it switched the check to `TransactionInScope`.
