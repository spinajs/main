---
"@spinajs/cache": patch
---

`delete(key)` and `set(key, value)` win over a computation of the same key that already runs in the process. Before, `wrap()` stored the older value afterwards, and a caller that came after the `delete` could join that computation and get it. A `TieredCacheStore` no longer puts an entry back into its memory tier when the entry was deleted or set during a read of the shared tier.

A computation in another process, and a `fill` of a `lookup` made before the `delete`, can still store the old value. Use a tag and `invalidate()` where that matters.
