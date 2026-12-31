---
"@spinajs/cache": minor
---

The protection around a store that fails exists once, for the store of a cache and for the lower tier of a `TieredCacheStore`, and uses the `CircuitBreaker` of `@spinajs/util`. `cache.breaker.failures` and `cache.breaker.resetAfter` mean the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache`: the class `Breaker` is gone, and `TieredCacheStore.useTiers()` takes settings instead of a breaker.

```ts
// before
new TieredCacheStore().useTiers(upper, lower, new Breaker(5, 10_000), 'shared', 600_000);
// after
new TieredCacheStore().useTiers(upper, lower, { name: 'shared', breakerFailures: 5, breakerResetMs: 10_000, maxTtlMs: 600_000 });
```

An invalidation that a store refuses no longer counts towards its breaker when it is sent. It counts when the next call sends it again and the store refuses it once more. The value behind it is not served in either case.
