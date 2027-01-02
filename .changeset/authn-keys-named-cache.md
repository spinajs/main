---
"@spinajs/authn": major
"@spinajs/authn-keys": major
---

`DefaultKeyRegistry` keeps keys in the cache `authn-keys` of `@spinajs/cache`, which the package now installs in place of `@spinajs/message-bus`. What is remembered and when it is dropped stays the same, except that any invalidation in the process keeps a lookup that is running from being stored. To migrate:

- `authn.keys.cache.maxEntries` is now `cache.caches.authn-keys.maxEntries`. `authn.keys.cache.ttlSeconds` stays; `cache.ttlJitter` shortens it by up to 10 percent, and a value set at run time now counts from the next lookup.
- The package lists the cache in the configuration it ships. An application or a test that does not load the configuration files of the packages adds `cache: { caches: { 'authn-keys': {} } }`.
- `cache.caches.authn-keys.store` takes only `MemoryCacheStore`, or the application does not start: keys stay in the memory of the process.
- `KeyRegistry` is now a service class of `@spinajs/di`. A registry of your own that extends it changes nothing; one that only `implements` it extends it now.
- `CachedKeyStore` and `KeyCacheOptions` are gone. Code that wrapped a store of its own in one resolves `KeyRegistry` and calls `byId`.
- A subclass of `DefaultKeyRegistry` uses `this.Caches`, a `CacheService`, in place of `this.Bus`, and `this.Store` in place of `this.store`; `this.Log` and `this.CacheOptions` are gone.
- A `KeyStore` of your own returns plain data from `get`: a record that is an instance of a class is refused by the cache.
- A tag that could not be published is logged by the logger `cache`, as a warning and without the `kid`. Before, it was an error of the logger `authn-keys`.
