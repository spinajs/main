---
"@spinajs/cache-redis": patch
---

`RedisCacheConnection` takes `keyPrefix`, `commandTimeout` and `maxRetriesPerRequest` from the validated `cache.redis` section only (schema defaults `cache:`, 500, 1), the new `CacheRedisConfigBootstrapper` registers the schema again where the import-time registration is gone, and the package ships `lib/config/cache-redis.js` with the same values.
