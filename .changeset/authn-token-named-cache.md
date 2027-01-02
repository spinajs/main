---
"@spinajs/authn-token": major
---

Accepted tokens are remembered in the cache `authn-token` of `@spinajs/cache`, which the package now installs in place of `@spinajs/message-bus`. What is remembered and when it is dropped stays the same. To migrate:

- `authn.token.cache.maxEntries` is now `cache.caches.authn-token.maxEntries`. `authn.token.cache.ttlSeconds` stays; `cache.ttlJitter` shortens it by up to 10 percent.
- The package lists the cache in the configuration it ships. An application or a test that does not load the configuration files of the packages adds `cache: { caches: { 'authn-token': {} } }`.
- `cache.caches.authn-token.store` takes only `MemoryCacheStore`, or the token service does not start: accepted tokens stay in the memory of the process.
- `TokenValidationCache`, `TokenCacheConfig` and `ValidatedToken` are gone. A subclass of `DbTokenService` uses `this.Caches`, a `CacheService`, in place of `this.Bus`; `TokenValidator.forget` and `stamp` are gone, and `TokenValidator` resolves to a promise.
- A tag that could not be published is logged by the logger `cache`, as a warning and without its name. Before, it was an error of the service's own logger.

After `touch`, the next request reads the token from the database once more.
