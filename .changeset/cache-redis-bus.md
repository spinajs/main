---
"@spinajs/cache-redis": minor
"@spinajs/cache": minor
---

`RedisTagBus` (`cache.bus: "RedisTagBus"`) carries cache invalidations between processes over Redis pub/sub, on a subscriber connection of its own. A bump published while a process is disconnected is lost; when the bus subscribes again it reports a gap, and every cache of the process drops what it holds in memory. A `SUBSCRIBE` that Redis refuses (an ACL user without the bump channel) is asked again on the same connection after 1 s, doubling up to 30 s, and logged once. `@spinajs/cache` gains `TagBus.onGap`, which a bus that never loses deliveries does not call, and `clearLocal()` on `CacheStore`, `MemoryCacheStore` (with `clearNow()`), `TieredCacheStore` (its memory tier), `NamedCache` and `CacheService`. The opt-in `docker-compose.yml` gets a `redis` service under the `test` profile for the package's server suite.
