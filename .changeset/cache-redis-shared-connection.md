---
"@spinajs/cache-redis": patch
---

The errors of failed Redis commands no longer hold the arguments of the command. The log lines of `@spinajs/cache` and `@spinajs/cache-redis` could show the password of `cache.redis`, cache keys and tags while Redis refused a command.

`RedisCacheConnection` now extends `RedisConnection` of `@spinajs/redis`. An outage is one line of level `error` with the text `Redis connection error`, where it was a warning. A message on the bump channel that is not a list of bumps is logged with its text. `createSubscriber()` is replaced by `duplicate(options, outage)`, `standalone()` takes the commands to run as a function, and `RedisCacheStore` gets its connection injected, so its `useConnection()` is gone.
