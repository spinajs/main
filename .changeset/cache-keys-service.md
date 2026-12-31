---
"@spinajs/cache": minor
"@spinajs/testing-orm": patch
---

The key of an entry in its store comes from the service `CacheKeys`, which gets every registered `CacheScope` by injection. Every key is the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache`: `cacheKey()` and `scopeSegments()` are gone. `CacheKeys.storeKey(cache, key)` does both, and answers `null` when a scope says not to cache.

```ts
// before
const segments = await scopeSegments(container);
const storeKey = segments === null ? null : cacheKey('default', key, segments);
// after
const storeKey = await container.resolve(CacheKeys).storeKey('default', key);
```
