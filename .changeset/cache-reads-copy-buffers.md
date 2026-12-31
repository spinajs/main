---
"@spinajs/cache": patch
---

A `Buffer` or typed array read from a cache, alone or inside an object, is a copy of its own. Before, it was a view of the bytes the memory store holds, also as the upper tier of a `TieredCacheStore`, so a reader that changed it in place changed the cached value for every later reader and for the callers that had joined the same `wrap()` computation.
