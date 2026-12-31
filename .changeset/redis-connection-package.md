---
"@spinajs/redis": minor
---

New package `@spinajs/redis`: the base class `RedisConnection` for a service that keeps a Redis connection of its own. A subclass names its configuration section and its logger; the class opens the `ioredis` client, writes one log line per outage, removes keys, values and passwords from the errors of failed commands, and closes within a second. `@spinajs/redis/testing` has `FakeRedis`, a scripted server for tests of connection errors.
