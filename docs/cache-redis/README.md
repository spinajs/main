# `@spinajs/cache-redis`

A shared store for [`@spinajs/cache`](../cache/README.md) in Redis. Nothing is cached in Redis unless a cache names
`RedisCacheStore` as its store, or as the lower tier of a `TieredCacheStore`.

## Install and configure

```sh
npm install @spinajs/cache-redis
```

```ts
import '@spinajs/cache-redis';
```

```json
{
  "cache": {
    "redis": { "url": "redis://127.0.0.1:6379/0", "keyPrefix": "cache:" },
    "caches": {
      "direct": { "store": "RedisCacheStore" },
      "shared": { "store": "TieredCacheStore", "lower": "RedisCacheStore", "consistency": "eventual" }
    }
  }
}
```

`cache.redis` is this package's own connection, `RedisCacheConnection`: the session and email-verification packages keep
theirs. It is a [`RedisConnection`](../redis/01-redis-connection.md), which says how to subclass it. Every key except `url` and
`keyPrefix` is an [ioredis option](https://github.com/redis/ioredis) (`host`, `port`, `password`,
`db`, `tls`, `sentinels`, ...). A `url` must start with `redis://` or `rediss://`;
for a Unix socket set `path`. A `password` that begins like `name://`, such as a reference whose
[protocol](../configuration/05-config-var-protocols.md) nobody registered, stops the app at boot.

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | none | `redis://[user:password@]host:port/db`, `rediss://` for TLS; what it names wins over the key of the same name (`host`, `port`, `password`, `db`) |
| `keyPrefix` | `cache:` | prefix of every key this package writes, and of the channel `<keyPrefix>messages`; give each application and environment its own: on one prefix they read each other's values |
| `commandTimeout` | `500` | milliseconds one Redis command waits before it fails. `wrap` on a Redis that hangs sends two commands before it computes, so it waits twice as long, until the breaker opens |
| `maxRetriesPerRequest` | `1` | reconnect attempts a command waits for |

## What is stored

| Key | Holds | Expires |
| --- | --- | --- |
| `<keyPrefix>e:<cache key>` | one entry: its tags, the versions they had, its times, its value | after `ttl + swr`, at most `cache.maxTtl` |
| `<keyPrefix>v:<tag>`, the tag URI-encoded | the current version of a tag, a random token | `cache.maxTtl` after the last bump, or the last miss or write that used the tag; a hit does not renew it |

The cache key starts with the name of the cache: `cache('shared').get('user:1')` reads `cache:e:shared//user:1`. A
[`CacheScope`](../cache/README.md#scope) adds its segments before the `//`. Two caches never share an entry; the version
of a tag is one for all of them.

A read is one Lua script: it loads the entry, compares the versions it was stored with to the current ones, and
deletes it when one moved or is gone. A version is a token made of a random value of the call that wrote it and the
Redis time it ran at, so no tag gets back a version an entry still holds, also when a command is sent again after a
reconnect. When Redis drops the version of a tag (an eviction under `maxmemory`; the key's expiry; a flush; a restart
without persistence), every entry holding the old version is a miss and the tag gets a new
token: misses, never an old value. Every process reads the same versions, so an invalidation in one process is seen by
the others at once, also without a message transport and also from a process that only writes; a transport is needed for
the memory tier of a `TieredCacheStore`.

## When Redis fails

A Redis that is down or does not answer within `commandTimeout` is a miss: the value is computed and returned, and the
failure is counted (`cache.error`) and logged. After `cache.breaker.failures` failures in a row the store is not called
for `cache.breaker.resetAfter`, then one call tries it again. The connection logs an outage as one
warning until Redis was ready again. No logged error holds the arguments of a failed command.

A bump Redis did not confirm (it was down, full, or slower than `commandTimeout`) is kept and sent again before Redis is read
or written by that process; until then that process reads misses. A bump that timed out at the client but ran in Redis
is then applied twice, which costs a miss. A process that was not running for the whole outage has nothing to send: it
can read an entry from before the bump as valid until a process that kept the bump has used Redis, at most
`cache.maxTtl` after the write.

## One Redis for the cache and the sessions

`maxmemory` and `maxmemory-policy` hold for the whole Redis server. Another `db` or `keyPrefix` does not separate the cache
from the sessions of [`@spinajs/session-provider-redis`](../session-provider-redis/README.md).

| `maxmemory-policy` | The cache | The sessions |
| --- | --- | --- |
| `allkeys-*` | loses entries: misses | **do not use**: an evicted index set hides its sessions from a ban |
| `volatile-*` | loses entries: misses. Every key of the cache has an expiry | an evicted session signs its user out. The index sets have no expiry and stay |
| `noeviction` | a full Redis refuses new entries and invalidations; other processes can read the old value until the refused invalidation was sent | a full Redis refuses logins, and requests that renew a session fail |

- **Two servers** are the better setup: `allkeys-lru` for the cache, `noeviction` and an alert on memory for the sessions.
- **One server:** use `volatile-lru`, and give it enough memory that sessions are not evicted. Give the two a different
  `keyPrefix`, for example `shop:cache:` and `shop:`, so that deleting the `shop:cache:*` keys keeps the sessions.

## Shutdown

The connection opens on the first cache call or bus message, and the container [disposes the latest resolved service
first](../di/10-service-lifecycle.md#important-behaviour). It is then closed before a server resolved at boot has
finished its running requests: their reads are misses, and an invalidation they make is **lost**, so other processes keep
the old value for up to `cache.maxTtl`. Resolve the connection before the server:

```ts
await DI.resolve(Configuration);
await DI.resolve(RedisCacheConnection);
const server = await DI.resolve(HttpServer);
```

## Limits

- Standalone Redis and Sentinel. Not Redis Cluster: the read script reads version keys it is not passed. The store asks
  Redis once (`INFO cluster`) and, on a cluster node, logs a warning and reads every call as a miss; a Redis that
  refuses `INFO` is read as a miss too, so the Redis user of `cache.redis` must be allowed to run `INFO`.
- One shard. The scripts read keys they are not passed, so `cache.redis` must reach a single Redis (standalone or a
  Sentinel master). Proxies that shard keys (twemproxy, Envoy, sharded Redis Enterprise or Azure Enterprise databases)
  and Redis-compatible servers that refuse undeclared keys in scripts (Dragonfly without `allow-undeclared-keys`) are
  not supported: on them every call reads a miss or, behind a sharding proxy, invalidations may not be seen.
- Redis 5 or later: the scripts read the server time (`TIME`) before they write.
- Values are stored as base64 text, about a third larger than their bytes.
- A process compares the write time of an entry with its own clock. On a host whose clock runs ahead by more than
  `ttl + swr`, the entries of other hosts are misses. Redis ends an entry by its own clock.
- An invalidation is as durable as Redis makes it. After a failover to a replica that had not received the last
  bumps, or a restore from an older snapshot, the old versions come back with the entries that hold them, and those
  entries are valid again, at most `cache.maxTtl` (one hour by default) after the write they missed (an entry ends
  `cache.maxTtl` after its versions were read). Delete the `<keyPrefix>*` keys after a restore, and keep
  `cache.maxTtl` short for data where a failover must not show old values.

## Tests against a real Redis

The tests of this package run on `ioredis-mock`. `test/redis-server.test.ts` runs the Lua scripts of the store and the
message transport against a real Redis, and only when `CACHE_REDIS_URL` names one:

```sh
docker compose --profile test up -d --wait redis
CACHE_REDIS_URL=redis://127.0.0.1:16379/15 npm test -w @spinajs/cache-redis
docker compose --profile test rm -sfv redis
```

It writes under a random key prefix and deletes only its own keys. One test runs `SCRIPT FLUSH`, so give it a Redis of
its own.

## Related packages

- [Recipes](recipes/README.md): share one cache across instances, invalidate memory caches, keep hot values in memory.
- [Messages of the message bus](02-message-transport.md): `RedisMessageTransport` carries the messages of
  [`@spinajs/message-bus`](../message-bus/README.md).
- [Redis connection](../redis/01-redis-connection.md): the base class of `RedisCacheConnection`, and tests of connection
  errors.
