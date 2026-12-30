---
"@spinajs/cache": minor
---

Opening the store of a cache, keeping the invalidations it could not take and logging its failures are in one place now, for the store of a cache and for the lower tier of a `TieredCacheStore`. Calls, metrics and log lines are the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache` that makes a `NamedCache` with a host of its own: `CacheHost` has `settings(name)`, `openStore(name)` answers the store alone, and the type `OpenedStore` is gone.

```ts
// before
const host = { maxTtlMs, invalidate, openStore: async () => ({ store, settings }) };
// after
const host = { maxTtlMs, invalidate, settings: () => settings, openStore: async () => store };
```
