---
"@spinajs/cache-redis": patch
"@spinajs/redis": patch
---

`RedisCacheConnection` now extends `RedisConnection` of `@spinajs/redis` instead of having its own code to open, watch and close Redis. `createSubscriber()` is replaced by `duplicate(options, outage)`, `standalone()` takes the commands to run as a function, and `RedisCacheStore` gets its connection injected, so its `useConnection()` is gone.

When Redis answers that it does not know a command, it repeats the arguments in its message. They no longer reach the log lines of `@spinajs/cache` and `@spinajs/cache-redis`.

`RedisConnection` has a protected `reportOutage(error, outage)`, which a subclass overrides to log an outage at another level. An outage of the cache stays a warning.
