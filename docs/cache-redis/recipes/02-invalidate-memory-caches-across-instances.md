# Invalidate memory caches across instances

Each replica keeps its cache in its own memory, which is the fastest read there is, but `invalidate(tags)` in one replica leaves the others serving the old value until its `ttl` ends. Import `@spinajs/cache-redis`: every invalidation is then published over Redis pub/sub and applied by every replica within milliseconds. The values stay in memory; Redis carries only the tags.

## When to use

- Values are small and read very often, so a memory read per request matters more than sharing the computation.
- Several replicas cache the same data, and a write in one must reach all of them.
- You use `@spinajs/cache` memory caches today and want cross-process invalidation without moving the values to Redis.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/cache-redis`
- A Redis every replica reaches, configured under `cache.redis` (see [Share one cache across instances](01-share-a-cache-across-instances.md#steps) for the connection keys).

## Steps

1. Import `@spinajs/cache-redis` in the entry file of every process. It registers `RedisMessageTransport`.
2. Configure the connection. With `@spinajs/cache-orm` installed too, also set `messageBus.transport` to `RedisMessageTransport`: two packages then offer a transport, and the application does not start until one is named.

```json
{
  "cache": {
    "redis": { "url": "redis://127.0.0.1:6379/0", "keyPrefix": "shop:cache:" },
    "caches": {
      "catalog": { "maxEntries": 5000 }
    }
  }
}
```

3. Cache and invalidate as before. The caches keep their `MemoryCacheStore`; only the way of an invalidation changed.

```ts sample
import '@spinajs/cache-redis';
import { anyTag, cache, rowTag } from '@spinajs/cache';

interface Category {
  id: string;
  title: string;
  parentId: string | null;
}

const categories = new Map<string, Category>([['c-1', { id: 'c-1', title: 'Lighting', parentId: null }]]);

async function loadTree(): Promise<Category[]> {
  return [...categories.values()];
}

// Read on every page: served from this replica's memory.
export function categoryTree(): Promise<Category[]> {
  return cache('catalog').wrap('categories:tree', { ttl: '30m', tags: [anyTag('category')] }, loadTree);
}

// Drops the tags here at once and publishes them; every other replica drops its copy when the message arrives.
export async function renameCategory(id: string, title: string): Promise<void> {
  const category = categories.get(id);
  if (category === undefined) return;
  categories.set(id, { ...category, title });
  await cache('catalog').invalidate([rowTag('category', id), anyTag('category')]);
}
```

## How it works

```mermaid
sequenceDiagram
  participant A as Replica A
  participant R as Redis channel
  participant B as Replica B
  A->>A: invalidate(any:category) drops the tag in its own caches
  A->>R: PUBLISH the tags on keyPrefix + messages
  R->>B: deliver the tags
  B->>B: drop the tags in every configured cache
```

- `RedisMessageTransport` publishes on `<keyPrefix>messages` and listens on a second connection, opened from the same `cache.redis` and closed with it.
- A message carries tags, never a key or a value. The process that published ignores its own message when it comes back.
- Redis pub/sub keeps nothing. When the connection comes back after an outage, every cache of the process drops what it holds in memory and recomputes. The same happens once at start, for what was cached before the process listened.

See [Messages of the message bus](../02-message-transport.md) and [The message bus](../../cache/01-bus-and-tiers.md#the-message-bus) for the full rules.

## Variations

- **Redis ACLs.** The Redis user needs the channel for `SUBSCRIBE` and `PUBLISH`: `&shop:cache:messages` for the prefix above, or `allchannels`. Since Redis 7 a new user has no channel.
- **Values in Redis too.** A cache whose store is `RedisCacheStore` needs no messages: every process reads the versions in Redis. They matter for memory caches and for the memory tier of a `TieredCacheStore`, see [Keep hot values in memory in front of Redis](03-memory-tier-in-front-of-redis.md).
- **Tests.** Set `messageBus.transport` to `InProcessTransport` in the test configuration, so a test app opens no subscriber connection.

## Pitfalls

- **A lost message leaves a copy stale until its `ttl` ends.** A message published while a replica is disconnected never reaches it, and a publish that fails in the writer (its connection is down, or Redis answers later than `commandTimeout`) may reach no replica; the writer logs it. Keep `ttl` short for values that must be fresh everywhere, or read them from `RedisCacheStore`.
- **A process that does not import the package** neither sends nor hears invalidations, and no error says so unless `messageBus.transport` names the transport.
- **Every app on one `keyPrefix` shares the channel.** Two applications on the same Redis and prefix drop each other's tags: costly misses, and never wrong values while the caches are in memory. With `RedisCacheStore` they also read each other's entries. Give each application its own prefix.
- **Tags are not scoped by tenant.** Dropping `any:category` in one tenant drops it for every tenant and every replica.

## See also

- [Messages of the message bus](../02-message-transport.md)
- [Invalidate cached values across worker threads](../../cache/recipes/05-invalidate-across-worker-threads.md): a transport of your own, inside one process
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
