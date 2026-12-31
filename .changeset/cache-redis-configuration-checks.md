---
"@spinajs/cache-redis": minor
---

`cache.redis.url` is checked at boot: it must start with `redis://` or `rediss://`. Before, a secret reference such as `aws-secrets://prod/redis` whose protocol no imported package registers was used as an address, and every read of the cache was a miss. A `url` such as `cache.example:6379` or `/run/redis.sock` is refused now: write `redis://cache.example:6379`, or set `path`.
