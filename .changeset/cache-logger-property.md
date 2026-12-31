---
"@spinajs/cache": patch
---

`CacheService`, `NamedCache`, `TieredCacheStore` and `InProcessTagBus` log through a `@Logger('cache')` property, so a subclass can log through it too. The lines, their logger name and their fields stay the same, and a logger that cannot write still never turns a cache failure into an error.
