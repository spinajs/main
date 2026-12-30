---
"@spinajs/cache": patch
---

A `TieredCacheStore` with `consistency: 'eventual'` asks the shared tier once the `ttl` of its own copy has ended, also inside the `swr` window. Before, a process kept answering its stale copy and computed the value again although another process had already stored a fresh one. The newer of the two entries is the answer; the stale copy is still served when the shared tier has no entry or does not answer.
