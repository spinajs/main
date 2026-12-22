---
"@spinajs/cache-redis": patch
---

`RedisCacheConnection` takes `keyPrefix`, `commandTimeout` and `maxRetriesPerRequest` from the validated `cache.redis` section only (schema defaults `cache:`, 500, 1), and the package ships `lib/config/cache-redis.js` with the same values.
