---
"@spinajs/cache": patch
---

The `cache.*` schema now fills every default (`breaker`, each entry of `cache.caches`, and the `default` cache entry), the new `CacheConfigBootstrapper` registers it again where the import-time registration is gone, the package ships `lib/config/cache.js` with the same values, and `CACHE_DEFAULTS` is removed: the service reads the validated section as is.
