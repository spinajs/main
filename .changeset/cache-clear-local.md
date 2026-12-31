---
"@spinajs/cache-redis": minor
"@spinajs/cache": minor
---

After a gap in the connection of the message bus every cache of the process drops what it holds in memory, because a message may be lost. The method behind it is `clearLocal()` on `CacheStore`, `MemoryCacheStore` (with `clearNow()`), `TieredCacheStore` (its memory tier), `NamedCache` and `CacheService`. The opt-in `docker-compose.yml` gets a `redis` service under the `test` profile for the server suite of `@spinajs/cache-redis`.
