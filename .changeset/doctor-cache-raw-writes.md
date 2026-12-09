---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

The manifest records the models `@spinajs/cache-orm` tracks (`cacheModels`: each `@Cacheable` class, also through a base class, and each `registerCacheable` call, with its literal options). `spinajs doctor` gains `CACHE003` (warning): an `sql` template that writes the table of such a model, which the cache does not see; the comment `-- spinajs-cache-invalidated` in the template silences it.
