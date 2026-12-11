---
"@spinajs/cache-orm": minor
---

The read rules of the query cache: inside a transaction the cache is neither read nor filled, so every transactional read reaches the database; a miss right after an invalidation reads the primary (`cache.orm.replicaGuardMs`); populate selects inherit `.cache()`, each under its own key, and run uncached when they cannot be cached; a `@Cacheable({ ttl })` model's lookups by primary key are cached; `swr` serves a stale value while one refresh runs. `.cache()` on a statement scoped to the principal throws `CacheOpaqueStatement`, and `cache.orm.onOpaque: 'skip'` runs an opaque statement uncached.
