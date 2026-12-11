---
"@spinajs/cache-orm": minor
---

`@spinajs/cache-orm` declares which models are cacheable: `@Cacheable({ ttl?, partitionBy?, cache? })` and `registerCacheable(Model, options?)` turn on write tracking for the model's table, and `cache.orm` is the package's configuration section. Nothing is cached yet. `cacheTags()` now spells every table in lower case, as the tags a write bumps.
