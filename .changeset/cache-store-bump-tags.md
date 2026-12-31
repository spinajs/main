---
"@spinajs/cache": minor
"@spinajs/cache-redis": minor
"@spinajs/testing-orm": patch
---

`CacheStore.bump()` takes the tags. The type `TagBump` and the function `stampBumps()` are gone: no store used the stamp they carried.
