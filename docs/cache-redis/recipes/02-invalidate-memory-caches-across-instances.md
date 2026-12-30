# Invalidate memory caches across instances

Each replica keeps its cache in its own memory, which is the fastest read there is, but `invalidate(tags)` in one replica leaves the others serving the old value until its `ttl` ends. Name `RedisTagBus` as the tag bus: every invalidation is published over Redis pub/sub and applied by every replica within milliseconds. The values stay in memory; Redis carries only the tag bumps.

## When to use

- Values are small and read very often, so a memory read per request matters more than sharing the computation.
- Several replicas cache the same data, and a write in one must reach all of them.
- You use `@spinajs/cache` memory caches today and want cross-process invalidation without moving the values to Redis.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/cache-redis`
- A Redis every replica reaches, configured under `cache.redis` (see [Share one cache across instances](01-share-a-cache-across-instances.md#steps) for the connection keys).

## Steps

1. Import `@spinajs/cache-redis` in the entry file of every process.
2. Set `cache.bus` to `RedisTagBus`. Nothing else ranks this bus: without the key, the cache keeps `InProcessTagBus`, which reaches no other process.

```json
{
  "cache": {
    "bus": "RedisTagBus",
    "redis": { "url": "redis://127.0.0.1:6379/0", "keyPrefix": "shop:cache:" },
    "caches": {
      "catalog": { "maxEntries": 5000 }
    }
  }
}
```

3. Cache and invalidate as before. The caches keep their `MemoryCacheStore`; only the bus changed.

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

// Bumps the tags here at once, then publishes them; every other replica drops its copy when the message arrives.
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
  A->>A: invalidate(any:category) bumps its own caches
  A->>R: PUBLISH the bumps on keyPrefix + bumps
  R->>B: deliver the bumps
  B->>B: bump the tags in every configured cache
```

- `RedisTagBus` publishes on `<keyPrefix>bumps` and listens on a subscriber connection of its own, opened from the same `cache.redis` and closed with it.
- A message carries tags and the stamps of their bumps, never a key or a value. The process that published hears its own message too; applying it again costs a miss and nothing else.
- Redis pub/sub keeps nothing. When the subscriber connection comes back after an outage, the bus subscribes again and reports a gap: every cache of the process drops what it holds in memory and recomputes. The first subscription at start-up counts as a gap too, for what was cached before the bus listened.
- `@spinajs/cache-redis` registers the bus without a rank, so it is picked only by `cache.bus`. The cache resolves the bus on its first call.

See [Tag bus over Redis pub/sub](../01-tag-bus.md) and [The tag bus](../../cache/01-bus-and-tiers.md#the-tag-bus) for the full rules.

## Variations

- **Redis ACLs.** The Redis user needs the bump channel for `SUBSCRIBE` and `PUBLISH`: `&shop:cache:bumps` for the prefix above (`&cache:bumps` for the default one), or `allchannels`. Since Redis 7 a new user has no channel. When Redis refuses the `SUBSCRIBE`, the bus logs it once and asks again after 1 s, doubling up to 30 s, and hears no bump meanwhile.
- **Values in Redis too.** A cache whose store is `RedisCacheStore` needs no bus: every process reads the versions in Redis. The bus matters for memory caches and for the memory tier of a `TieredCacheStore`, see [Keep hot values in memory in front of Redis](03-memory-tier-in-front-of-redis.md).
- **Tests.** Set `cache.bus` to `InProcessTagBus` in the test configuration, so a test app opens no subscriber connection.

## Pitfalls

- **A lost message leaves a copy stale until its `ttl` ends.** A bump published while a replica is disconnected never reaches it, and a publish that fails in the writer (its connection is down, or Redis answers later than `commandTimeout`) may reach no replica; the writer logs it. Keep `ttl` short for values that must be fresh everywhere, or read them from `RedisCacheStore`.
- **A process that does not import the package** fails its first cache call with `InvalidOption`: `cache.bus` names a bus nobody registered.
- **Every app on one `keyPrefix` shares the channel.** Two applications on the same Redis and prefix bump each other's tags: costly misses, and never wrong values while the caches are in memory. With `RedisCacheStore` they also read each other's entries. Give each application its own prefix.
- **Tags are not scoped by tenant.** A bump of `any:category` from one tenant bumps the tag for every tenant and every replica.

## See also

- [Tag bus over Redis pub/sub](../01-tag-bus.md)
- [Invalidate cached values across worker threads](../../cache/recipes/05-invalidate-across-worker-threads.md): the same `TagBus` extension point, inside one process
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
