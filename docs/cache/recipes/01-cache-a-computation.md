# Cache an expensive computation

A slow query or an external API call runs on every request, although its result changes rarely. Wrap it in `cache().wrap()`: the first call computes and stores the value, the next calls get the stored copy until its `ttl` ends or one of its tags is invalidated.

## When to use

- A report, a price list or a settings tree is read far more often than it changes.
- An external API is slow, rate limited or billed per call.
- Many requests ask for the same value at once and should not all run the computation.

## What you need

- Packages: `@spinajs/cache`
- Nothing to configure for the cache `default`: it is a `MemoryCacheStore` with 50,000 entries and 128 MiB. Every other cache name must be listed under `cache.caches` (see [Configuration](../README.md#configuration)).

## Steps

1. Pick a key that names everything the value depends on: `prices:${region}:${currency}`. For long or structured inputs (a filter object, a statement and its bindings), build the key with `hashKey(parts)`.
2. Call `wrap(key, options, compute)`. `ttl` is milliseconds or a duration string (`'500ms'`, `'10s'`, `'5m'`, `'2h'`, `'1d'`, `'1w'`). `tags` name the data the value is built from, so a write can drop it later (see [Invalidate cached values when data changes](02-invalidate-on-change.md)).
3. To keep a group of values apart, with its own size limits, add a named cache under `cache.caches` and get it with `cache('<name>')`.

```json
{
  "cache": {
    "caches": {
      "reports": { "maxEntries": 1000, "maxBytes": 33554432 }
    }
  }
}
```

```ts sample
import { anyTag, cache, hashKey } from '@spinajs/cache';

interface PriceRow {
  sku: string;
  net: number;
  currency: string;
}

interface SalesFilter {
  from: string;
  to: string;
  regions: string[];
}

async function queryPriceList(region: string, currency: string): Promise<PriceRow[]> {
  return [{ sku: `${region}-100`, net: 120, currency }];
}

async function computeSales(filter: SalesFilter): Promise<{ total: number; regions: number }> {
  return { total: 48_200, regions: filter.regions.length };
}

// cache() resolves nothing until its first call, so module level is fine.
const reports = cache('reports');

export function priceList(region: string, currency: string): Promise<PriceRow[]> {
  return cache().wrap(`prices:${region}:${currency}`, { ttl: '10m', tags: [anyTag('price')] }, () => queryPriceList(region, currency));
}

export function salesReport(filter: SalesFilter) {
  // { regions: ['eu', 'us'], from, to } and { to, from, regions: ['eu', 'us'] } give one key.
  return reports.wrap(hashKey(['sales', filter]), { ttl: '1h', tags: [anyTag('order')] }, () => computeSales(filter));
}
```

## How it works

- **One computation per key.** Concurrent `wrap` calls for a key that is being computed wait for that computation and each get their own copy. A caller does not join a computation that began before an invalidation of one of its tags; it computes again. This holds within one process: two processes that miss at the same time both compute.
- **Failures are not cached.** A `compute()` that rejects rejects every caller waiting on it and stores nothing; the next call computes again.
- **Values are copies.** Values are stored with `node:v8`, so `Date`, `Buffer`, `BigInt`, `Map` and `Set` come back as they were, and every read gets its own copy: changing a returned object never changes the cache.
- **Lifetimes.** `cache.maxTtl` (default `'1h'`) caps every `ttl`. Every `ttl` is then shortened by a random fraction of itself, up to `cache.ttlJitter` (default `0.1`), so that entries written together do not all end together.
- **A failing store is a miss.** The error is logged on the logger `cache`, and `compute()` runs.

See [Reading and writing](../README.md#reading-and-writing), [Values](../README.md#values) and [Keys](../README.md#keys) for the full rules.

## Variations

- **Read and write in two calls.** `get(key)` returns a fresh value or `undefined`; `set(key, value, options)` stores; `delete(key)` removes one entry.
- **Store only results you trust.** `lookup(key, options)` returns a hit, or a miss with `fill(value)`. You decide whether to call `fill`, for example not for a partial answer of a degraded upstream. `fill` stores under the tag versions read at the lookup, so a write that happened in between still drops the value.

```ts sample
import { cache } from '@spinajs/cache';

interface SearchResult {
  items: string[];
  complete: boolean;
}

async function searchCatalog(query: string): Promise<SearchResult> {
  return { items: [`${query}-1`], complete: true };
}

export async function search(query: string): Promise<string[]> {
  const found = await cache().lookup<SearchResult>(`search:${query.normalize('NFC')}`, { ttl: '2m', tags: ['any:product'] });
  if (found.hit) {
    return found.value.items;
  }
  const result = await searchCatalog(query);
  if (result.complete) {
    await found.fill(result);
  }
  return result.items;
}
```

- **Tests without randomness.** Set `cache.ttlJitter` to `0` so every `ttl` stays as given. `createTestApp` of `@spinajs/testing` takes the config inline:

```ts sample
import { cache } from '@spinajs/cache';
import { createTestApp } from '@spinajs/testing';

export async function cachedTwice(): Promise<number> {
  const app = await createTestApp({ config: { cache: { ttlJitter: 0, caches: { reports: {} } } } });
  let runs = 0;
  try {
    const compute = async () => ++runs;
    await cache('reports').wrap('k', { ttl: '1m' }, compute);
    await cache('reports').wrap('k', { ttl: '1m' }, compute);
    return runs; // 1
  } finally {
    await app.dispose();
  }
}
```

## Pitfalls

- **"Not found" is cached too.** An `undefined` or `null` from `compute()` is stored like any other value. Tag it with what a later insert invalidates, or use `lookup` and do not call `fill`.
- **Class instances are refused.** A model, a luxon `DateTime` or any other class instance throws `CacheValueNotSerializable`, because it would come back without its methods. Return plain data from `compute()`.
- **`hashKey` refuses instances too.** It throws `InvalidArgument` naming the part (`$[1].since`). Pass a plain value: `dt.toISO()`, a primary key.
- **A cache name not in `cache.caches`** throws `CacheConfigError` on its first call. Only `default` exists without an entry.
- **`compute()` has no timeout.** One that never settles keeps every later caller of the key waiting. Give it its own timeout, and never call `wrap` for a key from inside that key's `compute()`.
- **`ttl` must be above 0.** `0`, a negative number or an unparsable string throws `InvalidArgument`.
- **The memory store lives in one process.** Other replicas keep their copies until they end, unless a message transport carries the invalidations; see [The message bus](../01-bus-and-tiers.md#the-message-bus) and [Choose a store](../README.md#choose-a-store).

## See also

- [`@spinajs/cache`](../README.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
- [Serve stale values while one refresh runs](03-stale-while-revalidate.md)
- [`@spinajs/cache-http`](../../cache-http/README.md): cache whole JSON replies of GET routes
