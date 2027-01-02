---
"@spinajs/cache": minor
---

`fill(value, tags)` of a `lookup` stores a value under tags that only the value tells, such as the owner of a row found by its key. The value is stored only if the store heard no invalidation since the lookup, which a store tells with the new optional `CacheStore.epoch`; `MemoryCacheStore` has it, under `RedisCacheStore` and `TieredCacheStore` such a `fill` stores nothing.

`MemoryCacheStore` ends an entry that was written at a later time than now: after the clock was set back, entries no longer live longer than their `ttl`.
