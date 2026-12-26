---
'@spinajs/durable': minor
'@spinajs/queue': patch
'@spinajs/workflow': patch
---

`RowLease.free(now)` returns the condition "no owner, or the lease has ended" for a `where()`. A scan for rows to claim uses the same rule as the claim; the outbox relay and the workflow engine do.
