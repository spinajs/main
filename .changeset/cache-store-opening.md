---
"@spinajs/cache": minor
---

One class opens the store of a cache, keeps the invalidations it could not take and logs its failures. Calls, metrics and log lines are the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache` that makes a `NamedCache` with a host of its own: `CacheHost` has `settings(name)`, `openStore(name)` answers the store alone, and the type `OpenedStore` is gone.
