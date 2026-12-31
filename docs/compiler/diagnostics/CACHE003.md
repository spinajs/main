# CACHE003

**Raw SQL that writes a cached table.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

An `sql` template that inserts into, updates, deletes from or replaces rows of a table whose model is declared cacheable, with `@Cacheable()` or `registerCacheable()`.

## Why it matters

`@spinajs/cache-orm` drops cached reads when the ORM writes the model. It does not see raw SQL, so the cached reads of that table stay as they were until their TTL ends.

## Example

```ts sample
// src/services/products.ts
import { Cacheable } from '@spinajs/cache-orm';
import { Model, ModelBase, Primary, executeSql, sql } from '@spinajs/orm';

@Model('products')
@Cacheable({ ttl: '10m' })
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;
  public Price: number;
}

export async function raisePrices() {
  await executeSql(sql`UPDATE products SET Price = Price + 1`);
}
```

## Fix

Invalidate the model after the write, then mark the template with the comment `-- spinajs-cache-invalidated`:

```ts sample
// src/services/products.ts
import { Cacheable, CachedModelInvalidator } from '@spinajs/cache-orm';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Model, ModelBase, Primary, executeSql, sql } from '@spinajs/orm';

@Model('products')
@Cacheable({ ttl: '10m' })
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;
  public Price: number;
}

@Injectable()
@Singleton()
export class Prices {
  @Autoinject(CachedModelInvalidator)
  protected Invalidator: CachedModelInvalidator;

  public async raise() {
    await executeSql(sql`
      -- spinajs-cache-invalidated
      UPDATE products SET Price = Price + 1`);
    await this.Invalidator.model(Product);
  }
}
```

The rule trusts the comment and does not look for the call. Write the comment only where the call is.

A write through the ORM (`Product.update(...)`) needs neither.

## Output

```text
warning CACHE003 src/services/products.ts:13:20  This sql template writes table 'products' of Product, a model declared cacheable, and the cache does not see raw SQL: cached reads of the table stay stale until their TTL. Call model(Product) of the service CachedModelInvalidator (@spinajs/cache-orm) after the write, then mark the template with the comment -- spinajs-cache-invalidated.
```

## Related

- [Limits of the cache rules](../12-cache-rules.md#cache003): templates and writes the rule does not see.
- [Invalidation](../../cache-orm/02-invalidation.md): what the ORM invalidates on its own.
- [All diagnostic codes](README.md).
