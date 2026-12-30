---
"@spinajs/cache-http": minor
---

`@ResponseCache` mounts one route middleware instead of two: `ResponseCacheMiddleware` keeps the reply, `ResponseValidatorMiddleware` keeps only the `ETag` and is mounted for `store: 'validator'` alone. A route that stores its reply asks the store less on a hit and on a miss, and writes each of its warnings once instead of twice. A matching `If-None-Match` on such a route is answered 304 from the stored reply, still without running the action; for very large bodies, `store: 'validator'` answers it without reading them.

`@Middleware(ResponseCacheMiddleware, options)` caches a route as `@ResponseCache(options)` does; wrong options, or a `store` the mounted class does not keep, fail the registration with the name of the route.

`ResponseValidatorMiddleware` no longer extends `ResponseCacheMiddleware`; the two share an internal base class. `ResponseReads.replayed()` and the refusal reason `replayed` are removed.
