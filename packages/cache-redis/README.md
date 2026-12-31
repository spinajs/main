# `@spinajs/cache-redis`

Redis for `@spinajs/cache`.

- `RedisCacheStore`: entries and tag versions in Redis, shared by every process; a read checks the versions of the
  entry's tags in the same round trip.
- `RedisMessageTransport`: the messages of `@spinajs/message-bus`, invalidations among them, over Redis pub/sub; after a
  reconnect a process drops what its caches hold in memory.

It opens a connection of its own from `cache.redis`. See `docs/cache-redis/README.md`.
