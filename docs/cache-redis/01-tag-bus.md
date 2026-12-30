# Tag bus over Redis pub/sub

`RedisTagBus` carries the tag bumps of `@spinajs/authn-cache`, `@spinajs/authz-cache` and `@spinajs/tenancy-cache` to
every other process within milliseconds. `cache().invalidate(tags)` does not use it: that is a
[message of the message bus](02-message-transport.md). It is the bus only where the configuration names it:

```json
{ "cache": { "bus": "RedisTagBus", "redis": { "url": "redis://127.0.0.1:6379/0" } } }
```

It publishes on `<keyPrefix>bumps` and listens on a subscriber connection of its own, opened from the same
`cache.redis` and closed with it. With Redis ACLs, the user needs that channel for `SUBSCRIBE` and `PUBLISH`
(`&cache:bumps` for the default prefix, or `allchannels`); since Redis 7 a new user has no channel. When Redis refuses
the `SUBSCRIBE`, the bus logs it once and asks again on the same connection after 1 s, doubling up to 30 s, and hears
no bump until Redis accepts.

## Lost messages

Redis pub/sub keeps nothing: a bump published while a process is disconnected never reaches it. What that can leave
stale:

| Cache | After a lost bump |
| --- | --- |
| store `RedisCacheStore` | nothing: every process reads the versions in Redis |
| `TieredCacheStore` with `consistency: "strict"` | nothing: every read is a read of Redis |
| `TieredCacheStore` with `consistency: "eventual"`, or a memory cache | the entry, until its TTL or until the bus reconnects |

While the subscriber connection is down, the memory tier of an `eventual` tiered cache and every memory cache keep
answering from what they hold and hear no bump of another process; the entry's TTL is the bound.
A publish that fails in the writing process (its own connection is down, or Redis answers later than
`commandTimeout`) may reach no other process, and none of them sees a gap: the writer logs it, and for the memory
caches of the others the entry's TTL is the bound.
When its subscriber connection is back, the bus subscribes again and reports a gap; every cache of the process then
drops what it holds in memory (a tiered store its memory tier, a memory store everything) and reads Redis or recomputes.
The same happens once at start-up, for what was cached before the bus listened: the first subscription counts as a
gap too. A bump Redis itself refused is kept by the process and sent before it uses Redis again (see
[When Redis fails](README.md#when-redis-fails)).

## The server suite

The package's suite runs on `ioredis-mock`. `test/redis-server.test.ts` runs the store's Lua scripts and the bus
against a real Redis, and only when `CACHE_REDIS_URL` names one:

```sh
docker compose --profile test up -d --wait redis
CACHE_REDIS_URL=redis://127.0.0.1:16379/15 npm test -w @spinajs/cache-redis
docker compose --profile test rm -sfv redis
```

It writes under a random key prefix and deletes only its own keys. One test runs `SCRIPT FLUSH`, so point it at a
Redis of its own.
