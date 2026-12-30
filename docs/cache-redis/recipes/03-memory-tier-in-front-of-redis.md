# Keep hot values in memory in front of Redis

A shared Redis cache computes each value once for all replicas, but every read is a network round trip. A `TieredCacheStore` puts a memory tier in front of `RedisCacheStore`: hot values are answered from memory, a memory miss reads Redis and copies the entry up, and a value is computed only when neither tier has it. `RedisMessageTransport` of the same package keeps the memory tiers of the other replicas in step.

## When to use

- Values are read many times per request or per second, and a Redis round trip each time is too slow.
- The computation is expensive, so it should still run once for all replicas, not once per replica.
- Most reads may be a few milliseconds behind a write, but some reads (a checkout, a permission check) must see it at once.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/cache-redis`
- The connection under `cache.redis`, see [Share one cache across instances](01-share-a-cache-across-instances.md#steps).

## Steps

1. Configure a cache with `store: "TieredCacheStore"` and `lower: "RedisCacheStore"`. The upper tier is always a `MemoryCacheStore`; the cache's `maxEntries` and `maxBytes` bound it.
2. An invalidation in one replica reaches the memory tier of the others by itself. Only with `@spinajs/cache-orm` installed too, set `messageBus.transport` to `RedisMessageTransport`.
3. Pick the cache's `consistency`: `eventual` (the default) answers from memory first; `strict` reads Redis every time and uses the memory tier only as the place values are written to.

```json
{
  "cache": {
    "redis": { "url": "redis://127.0.0.1:6379/0", "keyPrefix": "shop:cache:" },
    "caches": {
      "prices": { "store": "TieredCacheStore", "lower": "RedisCacheStore", "consistency": "eventual", "maxEntries": 20000 }
    }
  }
}
```

4. Read as usual. A call that must see the latest invalidation passes `consistency: 'strict'` and reads Redis for that call only.

```ts sample
import '@spinajs/cache-redis';
import { anyTag, cache, rowTag } from '@spinajs/cache';

interface Price {
  sku: string;
  net: number;
  currency: string;
}

const priceRows = new Map<string, Price>([['p-100', { sku: 'p-100', net: 49, currency: 'EUR' }]]);

async function loadPrice(sku: string): Promise<Price | undefined> {
  return priceRows.get(sku);
}

const tagsOf = (sku: string) => [rowTag('price', sku), anyTag('price')];

// Product listings: memory first, then Redis, then the database.
export function listedPrice(sku: string): Promise<Price | undefined> {
  return cache('prices').wrap(`price:${sku}`, { ttl: '15m', tags: tagsOf(sku) }, () => loadPrice(sku));
}

// Checkout: skips the memory tier, so a price change made a moment ago in another replica is seen.
export function checkoutPrice(sku: string): Promise<Price | undefined> {
  return cache('prices').wrap(`price:${sku}`, { ttl: '15m', tags: tagsOf(sku), consistency: 'strict' }, () => loadPrice(sku));
}

export async function changePrice(sku: string, net: number): Promise<void> {
  const price = priceRows.get(sku);
  if (price === undefined) return;
  priceRows.set(sku, { ...price, net });
  await cache('prices').invalidate(tagsOf(sku));
}
```

## How it works

| Consistency | A read | Stale for at most |
| --- | --- | --- |
| `eventual` | the memory tier until the `ttl` of its entry ends; after that, or on a miss there, Redis, whose entry is copied up with its own lifetime. With `swr`, the stale entry of the memory tier is the answer only when Redis has no newer one or does not answer | nothing in the replica that invalidated; in the others the delay of the message, and after a lost message until the entry ends |
| `strict` | Redis, every time; a Redis that is down is a miss | nothing Redis does not show |

- A write goes to the memory tier, then to Redis, both under the tag versions read before the value was computed, so a bump in between leaves both invalid.
- An invalidation bumps the tags in the memory tier and in Redis. A message carries it to the memory tier of the other replicas; their Redis reads already see it.
- When Redis fails, what only Redis holds is a miss and new entries stay in the memory tier. After `cache.breaker.failures` failures in a row Redis is not called for `cache.breaker.resetAfter`. A bump Redis refused is kept and sent before the process reads or writes Redis again.
- After a gap (a reconnect, and once at start-up) the tiered store drops its memory tier and reads Redis again.

See [Tiered store](../../cache/01-bus-and-tiers.md#tiered-store) for the full rules.

## Variations

- **A whole cache in `strict`.** `"consistency": "strict"` on the cache makes every read go to Redis; a call can still pass `consistency: 'eventual'` to read memory first. `strict` needs no message to be correct, because every read is a read of Redis.
- **Several tiered caches.** Each cache under `cache.caches` gets its own memory tier and its own limits, and all of them share the one `cache.redis` connection and key prefix. The name of the cache is part of every key, so the same key in two caches is two entries; an invalidated tag is invalid in all of them.

## Pitfalls

- **`eventual` with `messageBus.transport` set to `InProcessTransport`** leaves the memory tier of every other replica stale until the entry ends.
- **`lower` must be a shared store.** `lower: "MemoryCacheStore"` gives two memory tiers in one process, and a `TieredCacheStore` cannot be a tier itself: that throws `CacheConfigError`. A missing `lower` throws `CacheConfigError` on the cache's first call.
- **The memory tier counts against the process.** `maxEntries` and `maxBytes` of the cache bound the memory tier of each replica; Redis is bounded by its own `maxmemory`.

## See also

- [Tiered store](../../cache/01-bus-and-tiers.md#tiered-store)
- [Share one cache across instances](01-share-a-cache-across-instances.md)
- [Invalidate memory caches across instances](02-invalidate-memory-caches-across-instances.md)
- [Serve stale values while one refresh runs](../../cache/recipes/03-stale-while-revalidate.md)
