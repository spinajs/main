---
"@spinajs/orm-pglite": patch
---

A health check no longer closes the PGlite instance while a transaction holds its session longer than `Pool.AcquireTimeout`: the transaction finishes and an in-memory database keeps its data.
