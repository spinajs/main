# Cache model lookups and lists

A customer page reads the same customer and the same invoice list on every request, while they change a few times a day. Declare the models `@Cacheable` and ask for a cache on the lists: lookups by primary key come from the cache without any change at the call site, a list is cached where you add `.cache()`, and every write the ORM makes to those tables drops the entries it affects.

## When to use

- A row is read by primary key far more often than it is written: a customer, a product, a setting.
- A list filtered by a foreign key or a tenant column is read on every page view.
- You want cached reads without writing cache keys, tags or invalidation code by hand.

## What you need

- Packages: `@spinajs/cache-orm`, `@spinajs/cache`, `@spinajs/orm` and a driver
- `import '@spinajs/cache-orm'` in the application entry, before the Orm boots. The Orm installs the `.cache()` builder method and the result cache when it resolves; without the import the builder has no `.cache()`.
- Nothing to configure for the cache `default`. Any other cache name must be listed under `cache.caches` (see [Cache an expensive computation](../../cache/recipes/01-cache-a-computation.md)).

## Steps

1. Declare each table you cache from with `@Cacheable()`. Give a `ttl` to cache lookups by primary key, and name in `partitionBy` the columns lists are filtered by.
2. Add `.cache({ ttl })` to a list query. The table it reads, and every table it joins, must be `@Cacheable`.
3. Write as usual. The ORM's writes to those tables drop the cached entries after the commit.

```ts sample
import '@spinajs/cache-orm';
import { Cacheable } from '@spinajs/cache-orm';
import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('customer')
@Cacheable({ ttl: '10m' })
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('invoice')
@Cacheable({ partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;

  public Total: number;

  @BelongsTo(Customer, 'customer_id', 'Id')
  public Customer: SingleRelation<Customer>;
}

export async function customerPage(customerId: number) {
  // Cached for 10 minutes by the model's ttl, tagged row:customer:<id>.
  const customer = await Customer.get(customerId);

  // Tagged part:invoice:customer_id=<id>: a write to another customer's invoice keeps this entry.
  const invoices = await Invoice.where('customer_id', customerId).orderBy('Id').cache({ ttl: '5m' });

  return { customer, invoices };
}

export async function invoicesWithCustomer(customerId: number) {
  // The joined customer table is cacheable too, so the statement may be cached.
  return await Invoice.where('customer_id', customerId).populate('Customer').cache({ ttl: '5m' });
}

export async function markPaid(invoiceId: number) {
  const invoice = await Invoice.getOrFail(invoiceId);
  invoice.Status = 'paid';
  // Drops row:invoice:<id>, the customer's list (part:invoice:customer_id=<id>) and any:invoice.
  await invoice.update();
}
```

## How it works

- **Key.** An entry is keyed by the connection, the compiled SQL, its bindings and the session settings, taken after every query middleware ran. A tenant or authorization filter a middleware adds is part of the key, so two tenants never share an entry.
- **Tags.** The package reads the compiled select and tags the entry with what it read: `row:<table>:<key>` for a lookup by primary key, `part:<table>:<column>=<value>` for a top-level `column = value` on a `partitionBy` column, `any:<table>` for everything else, including every joined table.
- **Writes.** Each ORM write to a cacheable table bumps the tags it touched once its transaction commits. An entry is valid only while none of its tags was bumped after its rows were read, so a select that was running during the write stores an entry that is already invalid. See [Invalidation](../02-invalidation.md) and [Keep cached lists correct after writes](02-keep-cached-lists-correct-after-writes.md).
- **Hits.** A hit returns the stored raw rows, which the ORM hydrates into new model instances. Changing them does not change the entry.
- **Lookups by key.** With a `ttl` on the model, `Customer.get(id)` and `where('Id', id)` are cached without `.cache()`. Every other statement is cached only where it asks.

The full rules (what counts as a lookup by key, which statements are refused, replicas, populate) are in [Reads](../01-reads.md).

## Variations

- **A separate cache.** `@Cacheable({ cache: 'orm' })` sends the model's lookups and the default of `.cache()` on its statements to the cache `orm`, configured under `cache.caches` with its own size limits. `.cache({ ttl: '5m', cache: 'reports' })` picks one per statement.
- **Serve stale rows while one refresh runs.** `.cache({ ttl: '1m', swr: '5m' })` answers a value up to five minutes past its `ttl` and refreshes it in the background, once per key, on the connection's primary. See [Serve stale values while one refresh runs](../../cache/recipes/03-stale-while-revalidate.md).
- **A model of another package.** You cannot put a decorator on a class you import. Call `registerCacheable(Model, options)` for it before the application boots; it takes the same options as `@Cacheable()`.
- **A tiered cache.** `.cache({ ttl: '5m', consistency: 'strict' })` overrides the configured consistency of the cache for this statement. Only a tiered store tells the two apart; see [`@spinajs/cache-redis`](../../cache-redis/README.md).

## Pitfalls

- **Declare before the boot.** `@Cacheable()` or `registerCacheable()` after the application booted throws `InvalidOperation`: the package indexes the cacheable models once per Orm.
- **Every table read must be cacheable.** `.cache()` on a statement that reads, or joins, a table of a model without `@Cacheable` throws `CacheUntrackedTable`: a write there would not drop the entry.
- **No cache inside a transaction.** A select inside `transaction()` (also inside `save()`) is neither answered from the cache nor stored. Read outside the transaction what may come from the cache.
- **Principal-scoped statements are refused.** `.cache()` on a statement that authz's `.accessible()`, `.withAccess()`, `.withFields()` or `.within()` scopes to the user throws `CacheOpaqueStatement`. Cache the unscoped data, or do not cache it.
- **`ttl` is capped.** `cache.maxTtl` (default `'1h'`) caps every `ttl`, the model's too.
- **A cache failure is a miss.** A failing store makes the statement run against the database and counts `cache.error`; a configuration error such as an unknown cache name throws `CacheConfigError`.

## See also

- [Reads](../01-reads.md)
- [Keep cached lists correct after writes](02-keep-cached-lists-correct-after-writes.md)
- [Cache a query with a raw condition or a sub-select](04-cache-a-query-with-raw-sql-or-a-sub-select.md)
- [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
- [Load an order with its customer and lines](../../orm/recipes/02-load-related-records.md)
