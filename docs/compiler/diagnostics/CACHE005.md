# CACHE005

**`.cache()` that throws when the query runs.** Severity: warning. Reported by: `spinajs build`, `spinajs doctor`.

## What it finds

A `.cache()` call of `@spinajs/cache-orm` that the run refuses. The build reports the first reason that applies:

1. The call is in the callback of a query that is merged into its parent: `leftJoin()` and the like, or `populate()` of a `belongsTo` or `hasManyToMany` relation. Message: `… throws InvalidOperation`.
2. The statement is filtered by `.accessible()`. Message: `… throws CacheOpaqueStatement, whatever its tags`.
3. The statement reads or joins a model that is not declared cacheable. Message: `… throws CacheUntrackedTable`.
4. The statement has a raw SQL fragment or a sub-select and `.cache()` names no `tags`. Message: `… throws CacheOpaqueStatement unless cache.orm.onOpaque is 'skip'`.

`spinajs build` reports the calls of every installed package. `spinajs doctor` repeats those of the app and of the packages [`spinajs.doctor.ownPackages`](../doctor.md#own-packages) names.

## Why it matters

Each of these calls compiles and fails on the first request that reaches it.

## Example

```ts sample
// src/services/products.ts
import '@spinajs/cache-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('products')
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;
  public Price: number;
}

export async function cheapProducts() {
  return Product.where('Price', '<', 10).cache({ ttl: '1m' });
}
```

## Fix

Declare the model cacheable:

```ts sample
// src/services/products.ts
import { Cacheable } from '@spinajs/cache-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('products')
@Cacheable()
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;
  public Price: number;
}

export async function cheapProducts() {
  return Product.where('Price', '<', 10).cache({ ttl: '1m' });
}
```

For the other reasons:

- merged query: call `.cache()` on the parent statement;
- `.accessible()`: remove `.cache()`. A statement filtered per principal is never cached;
- raw SQL or a sub-select: name the tags the rows depend on, `.cache({ ttl: '1m', tags: ['any:products'] })`.

## Output

```text
warning CACHE005 src/services/products.ts:12:42  .cache() reads Product, which is not declared cacheable, and throws CacheUntrackedTable. Declare it with @Cacheable() or registerCacheable(Product)
```

`spinajs build` prints the same finding as `warning CACHE005 src/services/products.ts:12 …`.

## Related

- [Limits of the cache rules](../12-cache-rules.md#cache005): calls that throw and are not reported.
- [Cached reads](../../cache-orm/01-reads.md): `.cache()` and its options.
- [All diagnostic codes](README.md).
