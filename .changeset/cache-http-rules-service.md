---
"@spinajs/cache-http": patch
---

The rules that decide whether a route may be cached (its method, its middlewares, its arguments, a tenant in the key) are in a service of their own, `ResponseCacheRules`, apart from the middleware that serves requests. The checks and their messages did not change.
