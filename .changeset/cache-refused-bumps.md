---
"@spinajs/cache": minor
---

A store that refused an invalidation bump, and the shared tier of a `TieredCacheStore`, are not read or written by the process until the bump was sent to them; until then their reads are misses. A bump that comes while a cache's store cannot be opened is sent to it once it opens. At most 10,000 tags are kept per store; past that the store is skipped for `cache.maxTtl`. `cache.skip` gains the reason `refused`.
