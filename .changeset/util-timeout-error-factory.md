---
"@spinajs/util": patch
"@spinajs/hooks": patch
"@spinajs/cache-http": patch
"@spinajs/telemetry": patch
"@spinajs/email-verification-redis": patch
---

`withTimeout(promise, ts, error)` of `@spinajs/util` also takes a function that builds the error, called only when the time is up. Hooks, the response cache, health checks and the Redis store of `@spinajs/email-verification-redis` use the shared timeouts; their limits and errors stay the same.
