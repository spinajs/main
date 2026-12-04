---
"@spinajs/cache": minor
"@spinajs/tracing": minor
---

Caches count `cache.hit`, `cache.miss`, `cache.stale`, `cache.store`, `cache.skip`, `cache.invalidate` and `cache.error` and time `cache.compute` through `Perf`, labelled with the cache and the layer, and mark the active span with `spina.cache.hit`, `spina.cache.name` and `spina.cache.tags`. A cache whose store keeps failing skips it for `cache.breaker.resetAfter`. `SpinaAttr` gains `CacheHit`, `CacheName` and `CacheTags`.
