---
"@spinajs/session-provider-redis": major
---

- The configuration schema knows `authn.session.redis.sentinels` and `authn.session.redis.name`. An empty list, an empty host or name, or a port outside 1 to 65535 now stops the start with the name of the key.
- `truncate()` reads the keys with `scanStream()` of ioredis and no longer holds every key it has seen in memory.

Breaking for subclasses: the protected `scanSessionKeys()` of `RedisSessionStore` is gone. Call `scanStream()` on `this.Client` instead. An override of it still compiles but is not called any more: override `keyPatterns()` to change what `truncate()` deletes.
