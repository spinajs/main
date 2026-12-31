---
"@spinajs/cache": minor
---

**Breaking** for code written against an earlier build of `@spinajs/cache`: `RefusedBumps`, `REFUSED_BUMPS_CAP`, `markCacheSpan` and `CACHE_SPAN_ATTRIBUTES` are no longer exported. They serve the package itself, and a cache behaves as before. For the names of the span attributes use `SpinaAttr.CacheHit`, `SpinaAttr.CacheName` and `SpinaAttr.CacheTags` of `@spinajs/tracing`.
