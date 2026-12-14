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

`cache.redis` is this package's own connection: the session and email-verification packages keep theirs. Every key
except `url` and `keyPrefix` is an [ioredis option](https://github.com/redis/ioredis) (`host`, `port`, `password`,
`db`, `tls`, `sentinels`, ...).

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | none | `redis://[user:password@]host:port/db`; the other keys apply on top of it |
| `keyPrefix` | `cache:` | prefix of every key this package writes; give each application its own |
| `commandTimeout` | `500` | milliseconds a cache call waits for Redis before it reads a miss |
| `maxRetriesPerRequest` | `1` | reconnect attempts a command waits for |

## What is stored

| Key | Holds | Expires |
| --- | --- | --- |
| `<keyPrefix>e:<cache key>` | one entry: its tags, the versions they had, its times, its value | after `ttl + swr`, at most `cache.maxTtl` |
| `<keyPrefix>v:<tag>` | the current version of a tag, a random token | `cache.maxTtl` after it was last read or bumped |

A read is one Lua script: it loads the entry, compares the versions it was stored with to the current ones, and
deletes it when one moved or is gone. A version is a token made of a random value of the call that wrote it and the
Redis time it ran at, so no tag gets back a version an entry still holds, also when a command is sent again after a
reconnect. When Redis drops the version of a tag (an eviction under `maxmemory`, any `maxmemory-policy`; the key's
expiry; a flush; a restart without persistence), every entry holding the old version is a miss and the tag gets a new
token: misses, never an old value. Every process reads the same versions, so an invalidation in one process is seen by
the others at once, also without a tag bus and also from a process that only writes; a bus is needed for the memory
tier of a `TieredCacheStore`.

## When Redis fails

A Redis that is down or does not answer within `commandTimeout` is a miss: the value is computed and returned, the
failure is counted (`cache.error`) and logged once per outage, and after `cache.breaker.failures` failures in a row the
store is not called for `cache.breaker.resetAfter`. A bump Redis did not confirm (it was down, or slower than
`commandTimeout`) is kept and sent again before Redis is read or written by that process; until then that process reads
misses. A bump that timed out at the client but ran in Redis is then applied twice, which costs a miss. A process that
was not running for the whole outage has nothing to send: it can read an entry from before the bump as valid until a
process that kept the bump has used Redis, at most `cache.maxTtl` after the write.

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
- An invalidation is as durable as Redis makes it. After a failover to a replica that had not received the last
  bumps, or a restore from an older snapshot, the old versions come back with the entries that hold them, and those
  entries are valid again, at most `cache.maxTtl` (one hour by default) after the write they missed (an entry ends
  `cache.maxTtl` after its versions were read). Delete the `<keyPrefix>*` keys after a restore, and keep
  `cache.maxTtl` short for data where a failover must not show old values.

See [Tag bus over Redis pub/sub](01-tag-bus.md) for `RedisTagBus` and the server suite.

See [Recipes](recipes/README.md) for task-first guides.
