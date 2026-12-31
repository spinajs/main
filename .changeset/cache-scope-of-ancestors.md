---
"@spinajs/cache": patch
"@spinajs/cache-http": patch
"@spinajs/testing-orm": patch
---

A cache key now holds the parts of a container and of all its ancestors. An `IdempotencyScopePart` or `ResponseCacheKeyPart` registered in the child container that runs the http server is added to those of the parent, such as the tenant and the language, instead of replacing them. The same holds for a `CacheScope` of a child container that has a `CacheService` of its own (`child({ isolateSingletons: true })`); a plain child shares the `CacheService` of its parent, which does not ask the scopes of the child. A child class with the same name as one of the parent still replaces that one. Parts registered with a factory or as `@NewInstance()` are in the key too. Register a part as a class or a factory: an `IdempotencyScopePart` bound only with `asValue` is no longer read, and a `CacheScope` bound that way never was. `scopeSegments()` returns a promise.
