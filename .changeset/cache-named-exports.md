---
"@spinajs/cache": minor
"@spinajs/cache-http": minor
---

`@spinajs/cache` and `@spinajs/cache-http` export the names meant for use, one by one, instead of whole files. `CACHE_HTTP_CONFIGURATION_SCHEMA` is now exported, as `CACHE_CONFIGURATION_SCHEMA` is.

**Breaking** for code written against an earlier build. These names were internal and have no replacement:

- `@spinajs/cache`: the types `CacheMetric`, `CacheSkipReason` and `CacheErrorOp`.
- `@spinajs/cache-http`: `resolveResponseCacheOptions()` and the type `ResolvedResponseCacheOptions`. `@ResponseCache` checks its options itself.
