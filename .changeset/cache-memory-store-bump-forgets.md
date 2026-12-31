---
"@spinajs/cache": patch
---

Invalidating tags that no entry has no longer empties a small `MemoryCacheStore`. The store keeps at most `4 * maxEntries` tag versions, and every invalidated tag took one of these places, so many invalidations of unrelated rows pushed out the versions of entries that were still valid. An invalidation now forgets the version of the tag, and the next read of the tag makes a new one.
