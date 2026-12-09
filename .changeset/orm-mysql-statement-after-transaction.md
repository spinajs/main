---
"@spinajs/orm-mysql": patch
---

A statement issued from a transaction's async context after that transaction ended (a promise the callback did not await) now runs outside any transaction, on a pooled connection of its own, and a lost connection under it is retried as under any statement outside a transaction. Before, it ran on the connection the transaction had released, which another request could be using inside its own transaction, so it committed or rolled back with that request's work.
