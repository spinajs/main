---
"@spinajs/cache": minor
"@spinajs/cache-http": patch
---

`CacheService` reads its configuration through `@Config`, and picks a store with `resolveNamedService()` as other packages do. `CacheService.settings(name)` gives the settings of a configured cache, and throws `CacheConfigError` for a name that `cache.caches` does not list, without opening the store.

**Breaking** for code written against an earlier build of `@spinajs/cache`: `readCacheConfig()`, `cacheSettings()`, `resolveStore()`, `CacheConfig`, `CacheEntryConfig` and `CacheService.config` are gone.

```ts
// before
cacheSettings(service.config, 'reports');
service.config.maxTtlMs;
// after
service.settings('reports');
service.maxTtlMs;
```

The list of caches and `cache.maxTtl` are read once, when the service resolves. A cache name with `.`, `[` or `]` is refused at start. An `InvalidOption` that a store throws in `configure()` is now reported as a `CacheConfigError` instead of being read as a miss.
