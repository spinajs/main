---
"@spinajs/cache-redis": minor
---

`cache.redis` is checked at boot: `url` must start with `redis://` or `rediss://`, and `host`, `port`, `path`, `username`, `password`, `db` and `tls` have types and bounds. Before, a secret for `url` that could not be read was used as an address, and every read of the cache was a miss. A `url` such as `cache.example:6379` or `/run/redis.sock` is refused now: write `redis://cache.example:6379`, or set `path`. `tls` must be an object: write `tls: {}` for `tls: true`, and `tls: { profile: 'RedisCloudFixed' }` for a profile name.
