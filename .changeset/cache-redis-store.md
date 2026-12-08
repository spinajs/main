---
"@spinajs/cache-redis": minor
---

New package `@spinajs/cache-redis`: `RedisCacheStore`, a shared store for `@spinajs/cache` in Redis, on a connection of its own from `cache.redis`. A read checks the versions of the entry's tags in the same round trip (one Lua script) and deletes an entry whose tag was bumped; a version is a random token, so no tag gets a version back, and a version Redis dropped (eviction, expiry, flush) makes the entries holding it misses. Usable as a cache's store or as the lower tier of a `TieredCacheStore`. A Redis that fails or answers later than `cache.redis.commandTimeout` (500 ms) is a miss; so is every call on a Redis Cluster node, which is not supported.
