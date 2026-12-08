---
"@spinajs/orm": patch
---

A select inside a transaction is never offered to a registered `QueryResultCache`: a cached answer could hide the transaction's own uncommitted writes or rows from before its snapshot. A select in an `afterCommit()` callback runs after the transaction ended and is still offered.
