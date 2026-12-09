---
"@spinajs/orm-sqlite": patch
---

A statement issued from a transaction's async context after that transaction ended (a promise the callback did not await) now waits at the writer gate like any statement from outside the open transaction, a select there goes to a read handle when the driver has a read pool, and an `SQLITE_BUSY` under it is retried. Before, it passed the gate and ran inside whichever transaction was open on the writer handle, committed or rolled back with it, and a read saw its uncommitted rows.
