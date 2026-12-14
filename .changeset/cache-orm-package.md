---
"@spinajs/cache-orm": minor
---

`@spinajs/cache-orm` declares which models are cacheable: `@Cacheable({ ttl?, partitionBy?, cache? })` and `registerCacheable(Model, options?)` turn on write tracking for the model's table, and `cache.orm` is the package's configuration section. `cacheTags()` spells every table in lower case, as the tags a write bumps. Other packages read which tables and models the cache tracks from the `CacheableModels` service (`of(Model)`, `ofTable(table)`, `all()`), and a declared class the Orm does not list fails with `CacheUnlistedModel`.
