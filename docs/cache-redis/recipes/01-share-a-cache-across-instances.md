# Share one cache across instances

Three replicas behind a load balancer each keep their own memory cache: each computes the same value once, and an invalidation in one replica does not reach the other two. Point the cache at `RedisCacheStore`: every replica reads and writes the same entries, and an invalidation in any of them is seen by all at once, with no message transport.

## When to use

- The app runs as several processes or hosts, and a value computed by one should serve all of them.
- A write in one replica must drop the cached value in every replica on the next read.
- The computation is expensive enough that one Redis round trip is cheaper than computing it once per replica.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/cache-redis`
- A standalone Redis or a Sentinel master, version 5 or later. Not Redis Cluster (see [Limits](../README.md#limits)).
- The cache recipes for keys, tags and `wrap`: [Cache an expensive computation](../../cache/recipes/01-cache-a-computation.md), [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md).

## Steps

1. Install the package and import it once in the entry file of every process that uses the cache. The import registers `RedisCacheStore`, `RedisMessageTransport` and the `cache.redis` schema.

```sh
npm install @spinajs/cache-redis
```

2. Configure the connection under `cache.redis` and name `RedisCacheStore` as the store of a cache. Give each application its own `keyPrefix`: two apps on one prefix share entries and invalidations.

```json
{
  "cache": {
    "redis": { "url": "redis://127.0.0.1:6379/0", "keyPrefix": "shop:cache:" },
    "caches": {
      "shared": { "store": "RedisCacheStore" }
    }
  }
}
```

3. Use the cache as any other. The code does not change with the store: `wrap`, `get`, `lookup`, `set`, `delete` and `invalidate` work the same.

```ts sample
import '@spinajs/cache-redis';
import { anyTag, cache, rowTag } from '@spinajs/cache';

interface Product {
  id: string;
  name: string;
  price: number;
}

const products = new Map<string, Product>([['p-100', { id: 'p-100', name: 'Desk lamp', price: 49 }]]);

async function loadProduct(id: string): Promise<Product | undefined> {
  return products.get(id);
}

async function saveName(id: string, name: string): Promise<void> {
  const product = products.get(id);
  if (product !== undefined) products.set(id, { ...product, name });
}

// Any replica: the first call computes, every later call of every replica reads Redis.
export function productPage(id: string): Promise<Product | undefined> {
  return cache('shared').wrap(`product:${id}`, { ttl: '10m', tags: [rowTag('product', id), anyTag('product')] }, () => loadProduct(id));
}

// Any replica: the next read of the product in any replica is a miss.
export async function renameProduct(id: string, name: string): Promise<void> {
  await saveName(id, name);
  await cache('shared').invalidate([rowTag('product', id), anyTag('product')]);
}
```

## How it works

- **One read, one round trip.** A read is one Lua script: it loads the entry, compares the tag versions the entry was stored with to the current ones in Redis, and deletes the entry when one moved or is gone.
- **Invalidation is shared state.** `invalidate(tags)` gives each tag a new version in Redis. Every process reads the same versions, so the bump is seen everywhere at once, also when the process that invalidates never read the cache.
- **What Redis holds.** `<keyPrefix>e:<key>` holds one entry and expires after `ttl + swr`, at most `cache.maxTtl`. `<keyPrefix>v:<tag>` holds a tag's version. Values are base64 text, about a third larger than their bytes.
- **A lost version is a miss.** When Redis evicts or forgets a version key, every entry holding the old version is a miss and the tag gets a new token. So an eviction under `maxmemory` costs misses, never old values. With `noeviction` a full Redis refuses invalidations instead, see [One Redis for the cache and the sessions](../README.md#one-redis-for-the-cache-and-the-sessions).
- **The connection is the package's own.** `cache.redis` opens one connection per container, and a second one to listen for messages; the session and email-verification packages keep theirs. Every key except `url` and `keyPrefix` is passed to ioredis (`host`, `port`, `password`, `db`, `tls`, `sentinels`, ...).

See [What is stored](../README.md#what-is-stored) for the full rules.

## Variations

- **A failing Redis is a miss, not an error.** A Redis that is down, or slower than `cache.redis.commandTimeout` (default `500` ms per command), makes `wrap` compute and return the value. The failure is counted as `cache.error` and logged; after `cache.breaker.failures` failures in a row (default 5) the store is not called for `cache.breaker.resetAfter` (default `'10s'`). Lower `commandTimeout` when a slow cache is worse than no cache:

```json
{ "cache": { "redis": { "url": "redis://127.0.0.1:6379/0", "commandTimeout": 100 }, "breaker": { "failures": 3, "resetAfter": "30s" } } }
```

- **Sentinel instead of a URL.** Leave `url` out and pass the ioredis Sentinel options:

```json
{
  "cache": {
    "redis": { "sentinels": [{ "host": "127.0.0.1", "port": 26379 }], "name": "cache-master", "keyPrefix": "shop:cache:" },
    "caches": { "shared": { "store": "RedisCacheStore" } }
  }
}
```

- **The cache `default` in Redis.** `default` takes a store like any other name: `"caches": { "default": { "store": "RedisCacheStore" } }`. `maxEntries` and `maxBytes` do not apply to `RedisCacheStore`; the Redis `maxmemory` setting bounds it.
- **Keep the password out of the file.** Write a reference in `cache.redis.url` or `cache.redis.password` and resolve it with a config var protocol, see [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- **No messages when every cache is in Redis.** Importing the package also turns on its message transport, and each replica that hears an invalidation gives the tag a new version again: a value cached in between is computed once more. When every cache of the application uses `RedisCacheStore`, set `messageBus.transport` to `InProcessTransport`; that also saves the second connection. Not with a cache in memory, and not with `@spinajs/authn-cache`, `@spinajs/authz-cache` or `@spinajs/tenancy-cache`: they need the messages.
- **Tests without a Redis server.** `RedisCacheConnection` builds its clients in the protected `createClient(url, options)`. A subclass registered over it in a test app can return an `ioredis-mock` client. `ioredis-mock` shares one keyspace per host and port, so give each test app a port of its own:

```ts sample
import '@spinajs/cache-redis';
import { cache } from '@spinajs/cache';
import { RedisCacheConnection } from '@spinajs/cache-redis';
import { Singleton } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';

let nextPort = 16_000;

@Singleton()
class MockRedisCacheConnection extends RedisCacheConnection {
  private readonly port = (nextPort += 1);

  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock({ ...options, port: this.port });
  }
}

export async function cachedOnce(): Promise<number> {
  const app = await createTestApp({
    config: { cache: { ttlJitter: 0, caches: { shared: { store: 'RedisCacheStore' } } } },
    register: (container) => container.register(MockRedisCacheConnection).as(RedisCacheConnection),
  });
  let runs = 0;
  try {
    const compute = async () => ++runs;
    await cache('shared').wrap('k', { ttl: '1m' }, compute);
    await cache('shared').wrap('k', { ttl: '1m' }, compute);
    return runs; // 1
  } finally {
    await app.dispose();
  }
}
```

## Pitfalls

- **An invalidation during shutdown is lost** when the connection was opened by a cache call: it closes before the HTTP server has finished its requests. Resolve `RedisCacheConnection` before the server, see [Shutdown](../README.md#shutdown).
- **A process that does not import the package** throws `CacheConfigError` on its first call of the cache: no `CacheStore` is registered under `RedisCacheStore`. Import `@spinajs/cache-redis` in the entry file of every process, workers and CLI commands included.
- **Redis Cluster and sharding proxies are not supported.** The read script reads version keys it is not passed. On a cluster node the store logs a warning and every call is a miss; behind a sharding proxy invalidations may not be seen. The Redis user must be allowed to run `INFO`, which the store asks once to detect a cluster.
- **A failover can bring old values back.** A replica that had not received the last bumps, or a restore from an older snapshot, brings back the old versions with the entries that hold them, for at most `cache.maxTtl` after the write. Delete the `<keyPrefix>*` keys after a restore, and keep `cache.maxTtl` short for data where that matters.
- **Every read is a network round trip.** For values read many times per request, put a memory tier in front, see [Keep hot values in memory in front of Redis](03-memory-tier-in-front-of-redis.md).

## See also

- [`@spinajs/cache-redis`](../README.md)
- [Invalidate memory caches across instances](02-invalidate-memory-caches-across-instances.md)
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
- [Metrics and traces](../../cache/02-metrics-and-traces.md)
