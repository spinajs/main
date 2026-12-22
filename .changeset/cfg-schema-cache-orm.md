---
"@spinajs/cache-orm": patch
---

`cacheOrmSettings()` returns the validated `cache.orm` section as is (the schema now also defaults `tagLog`), the package ships `lib/config/cache-orm.js` with the schema defaults, and `CACHE_ORM_DEFAULTS` is removed.
