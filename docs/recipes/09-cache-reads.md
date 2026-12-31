# Cache reads and keep the cache correct

Serve hot reads from a cache shared by every instance, and never serve a value older than the last write that changed it. ORM lookups and lists are cached by declaration, computed values by key, whole JSON replies per route, and every entry is tagged with what it read. A write through the ORM bumps those tags after it commits, so the next read misses and computes the new value.

## When to use

- The same rows are read far more often than written: a product catalog, settings, permissions of a page.
- The app runs on several instances, and an update on one must be visible on all of them at once.
- You want caching without a list of keys to delete after each write.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/cache-orm`, `@spinajs/cache-redis`, `@spinajs/cache-http`, `@spinajs/orm` with a driver
- A Redis server for the shared store.

## Steps

1. Import the packages in the app entry before the ORM boots, and put the default cache in Redis:

```ts
import '@spinajs/cache-orm';
import '@spinajs/cache-redis';
import '@spinajs/cache-http';
```

```json
{
  "cache": {
    "maxTtl": "1h",
    "redis": { "url": "redis://redis.internal:6379/0", "keyPrefix": "shop:" },
    "caches": { "default": { "store": "RedisCacheStore" } }
  }
}
```

2. Declare the model cacheable and cache the reads you repeat. `ttl` caches lookups by primary key; `.cache()` caches one select; `partitionBy` keeps a list of one category when another category changes.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Cacheable } from '@spinajs/cache-orm';
import { anyTag, cache } from '@spinajs/cache';

@Connection('default')
@Model('products')
@Cacheable({ ttl: '10m', partitionBy: ['CategoryId'] })
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  public CategoryId: number;

  public Name: string;

  public Price: number;
}

// cached by primary key, tagged row:products:<id>
export async function productById(id: number) {
  return Product.get(id);
}

// cached as one entry under the category's partition tag
export async function productsInCategory(categoryId: number) {
  return Product.where('CategoryId', categoryId).orderBy('Name').cache({ ttl: '5m' });
}

// a value you compute: any write to products drops it
export async function catalogSummary() {
  return cache().wrap('catalog:summary', { ttl: '15m', tags: [anyTag('products')] }, async () => {
    const products = await Product.all();
    return { count: products.length, cheapest: Math.min(...products.map((p) => p.Price)) };
  });
}

// no cache code: the update bumps row:, part: and any:products after its commit
export async function reprice(id: number, price: number) {
  const product = await Product.getOrFail(id);
  product.Price = price;
  await product.update();
}
```

3. Cache whole replies of public routes. The route still runs its policies on every request; the action runs once per key until the reply expires or a tag moves.

```ts sample
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';

declare function loadCategoryPage(categoryId: number): Promise<{ id: number; products: { id: number; name: string }[] }>;

@BasePath('catalog')
export class CatalogController extends BaseController {
  /** GET /catalog/3: one stored reply for every visitor, dropped by any write to products */
  @Get(':id')
  @Public('the catalog is public')
  @ResponseCache({ ttl: '1m', swr: '5m', scope: 'shared', sharedBecause: 'the catalog is the same for every visitor', tags: ['any:products'] })
  public async category(@Param() id: number) {
    return new Ok(await loadCategoryPage(id));
  }
}
```

4. Tell the cache about writes the ORM cannot see, such as raw SQL or an import run by another program:

```ts sample
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Cacheable, CachedModelInvalidator } from '@spinajs/cache-orm';

@Connection('default')
@Model('products')
@Cacheable({ ttl: '10m', partitionBy: ['CategoryId'] })
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  public CategoryId: number;
}

@Injectable()
@Singleton()
export class ProductFeeds {
  @Autoinject(CachedModelInvalidator)
  protected Invalidator: CachedModelInvalidator;

  public async afterNightlyImport(): Promise<void> {
    // every entry that read the products table
    await this.Invalidator.model(Product);
  }

  public async afterPriceFeed(productId: number, categoryId: number): Promise<void> {
    // the row and its partition only
    await this.Invalidator.row(Product, productId, { CategoryId: categoryId });
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant A as Instance A
  participant B as Instance B
  participant R as Redis
  participant DB as Database
  A->>R: read products:7, versions of row:products:7
  R-->>A: miss
  A->>DB: SELECT product 7
  A->>R: store with the tag versions read before
  B->>DB: UPDATE product 7, COMMIT
  B->>R: bump row:products:7, part:, any:products
  A->>R: read products:7
  R-->>A: stored versions differ, miss
  A->>DB: SELECT product 7
```

- An entry stores the versions its tags had before its value was computed, and a read returns it only while every version is still current. Invalidation moves versions; it never searches for entries, and a value computed from old rows is stored already invalid. See [`@spinajs/cache`](../cache/README.md).
- `@spinajs/cache-orm` derives the tags from the select: a lookup by key reads `row:`, a list filtered by a `partitionBy` column reads `part:`, anything else `any:`. Every ORM write to a cacheable table bumps the tags it touched after its transaction commits; a rollback bumps nothing. See [Reads](../cache-orm/01-reads.md) and [Invalidation](../cache-orm/02-invalidation.md).
- With `RedisCacheStore` every instance reads the same versions, so a write on one instance is seen by all at once, without a message bus. A Redis outage is a miss, never a stale hit. See [`@spinajs/cache-redis`](../cache-redis/README.md).
- `@ResponseCache` keys a reply by route, URL, `Accept`, language, tenant and scope. `scope: 'principal'` (the default) keeps one per caller; `'shared'` requires a reason. See [`@spinajs/cache-http`](../cache-http/README.md).

## Variations

- **Memory in front of Redis.** `{ "store": "TieredCacheStore", "lower": "RedisCacheStore", "consistency": "eventual" }` answers hot keys from process memory; the memory tier needs a [message transport](../message-bus/02-transports.md) to hear the invalidations of other instances. See [Bus and tiers](../cache/01-bus-and-tiers.md).
- **Stale while revalidate.** `swr` serves the old value at once and refreshes it in the background; see [Serve stale values while one refresh runs](../cache/recipes/03-stale-while-revalidate.md).
- **Per tenant.** `@spinajs/tenancy-cache` puts the tenant into every key; see [Cache per tenant](../cache/recipes/04-cache-per-tenant.md).
- **Only the ETag.** `@ResponseCache({ store: 'validator', ... })` keeps the reply's `ETag` and answers `304` before the action runs; see [Tags and validators](../cache-http/01-tags-and-validators.md).
- **Several named caches.** List them under `cache.caches` and pick one with `cache('name')`, `@Cacheable({ cache })` or `@ResponseCache({ cache })`.

## Pitfalls

- **Import before the ORM boots.** `.cache()`, `readSet()` and the write tracking exist only when `@spinajs/cache-orm` was imported before `Orm` resolved.
- **Raw SQL is invisible.** `executeSql`, triggers and other programs bypass the ORM; call `CachedModelInvalidator` after them. Every entry still ends at its `ttl`, capped by `cache.maxTtl`.
- **A shared reply must be the same for everyone.** A header the action reads goes into `vary`; a value a middleware puts in the request store needs a `ResponseCacheKeyPart`. Otherwise one caller's reply reaches another.
- **Values are copied.** Class instances, functions and symbols are refused with `CacheValueNotSerializable`. Cache plain data (`dehydrate()` a model), or cache the rows through `@spinajs/cache-orm`, which stores raw rows.
- **Give each app its own `keyPrefix`** when two apps share one Redis.

## See also

- [cache recipes](../cache/recipes/README.md)
- [Invalidate cached values when data changes](../cache/recipes/02-invalidate-on-change.md)
- [`@spinajs/cache-orm`](../cache-orm/README.md)
- [`@spinajs/cache-http`](../cache-http/README.md)
