---
"@spinajs/cache-orm": minor
"@spinajs/cache-http": minor
---

`@spinajs/cache-orm` and `@spinajs/cache-http/orm` export the names meant for use, one by one, instead of whole files.

**Breaking** for code written against an earlier build. These names were internal and have no replacement:

- `@spinajs/cache-orm`: `blindTags`, `cacheMethod`, `capturedTags`, `isRefusal`, `knownRowTags`, `nameOf`, `partitionTags`, `refuseMergedCache`, `reportedCount`, `toTagLogRow`, `writeTags`, `DECLARED_CACHEABLE_MODELS`, `LogCursor`, `MAX_GAPS`, `CACHE_TAG_LOG_TABLE`, `TAG_LOG_GAP_EXPIRED` and the type `CapturedRows`.
- `@spinajs/cache-orm`: the classes `CacheSelectExtension`, `CachedSelectGuard`, `CacheInvalidationMiddleware` and `CacheWriteObserver`. Importing the package still registers them.
- `@spinajs/cache-http/orm`: `UnseenReadGuard`. Importing the entry point still registers it.
