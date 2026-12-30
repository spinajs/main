---
"@spinajs/cache": minor
"@spinajs/cache-orm": patch
"@spinajs/cache-http": patch
"@spinajs/testing-orm": patch
---

The keys of cache entries come from the service `CacheKeys`. Each container has its own, with the `CacheScope`s registered in it and its ancestors. Every key is the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache`: `hashKey()`, `cacheKey()` and `scopeSegments()` are gone.

```ts
// before
const key = hashKey(['sales', filter]);
// after, in a class made by the container
@Autoinject()
protected Keys: CacheKeys;

const key = this.Keys.hash(['sales', filter]);
// after, outside a class
const key = DI.resolve(CacheKeys).hash(['sales', filter]);
```

`CacheKeys.storeKey(cache, key)` answers the key of an entry in its store, and `null` when a scope says not to cache. `statementKey()` of `@spinajs/cache-orm` takes the `CacheKeys` as its first argument. The error for a part that has no key encoding now begins with `stableEncode: the value at $[0]`.
