---
"@spinajs/authn": patch
---

`MemoryNonceStore.claim` takes every valid `Date`. It refused years before 1000 and after 9999, a limit of the database column of `DbNonceStore`, which still has it.
