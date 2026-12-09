---
"@spinajs/cache": patch
---

`CacheService` no longer keeps a named cache for a name the configuration does not list: a name built per request (which throws `CacheConfigError` on use, as before) left one object per distinct name for the life of the process.
