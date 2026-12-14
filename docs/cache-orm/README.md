# `@spinajs/cache-orm`

The query cache of the ORM. It keeps the raw rows of selects in `@spinajs/cache` and drops them when the ORM writes
the rows they were read from. Nothing is cached unless a statement calls `.cache()` or its model declares a `ttl`.
Import the package in the app entry before the Orm boots.

```ts
import '@spinajs/cache-orm';

@Connection('default')
@Model('invoice')
@Cacheable({ ttl: '10m', partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {}

await Invoice.get(17); // cached, tagged row:invoice:17
await Invoice.where('customer_id', 5).orderBy('due').cache({ ttl: '5m' }); // tagged part:invoice:customer_id=5
```

`@spinajs/orm` caches nothing; it has the seams a query cache plugs into (see
[Query result cache seams](../orm/27-query-result-cache.md)). This package builds on them and on
[`@spinajs/cache`](../cache/README.md).

What a select reads, its tags and its key:

```ts
const reads = Invoice.where('customer_id', 5).readSet();
const tags = Invoice.where('customer_id', 5).cacheTags();
const key = await Invoice.where('customer_id', 5).cacheKey();
```

| Page | What it covers |
|---|---|
| [Reads](01-reads.md) | `@Cacheable`, `.cache()`, keys and tags, what a select reads, what is refused, transactions, replicas, populate, staleness; `readSet()`, `cacheTags()`, `cacheKey()`; the text of a value in a tag |
| [Invalidation](02-invalidation.md) | which writes bump which tags, after the commit; `invalidateModel`, `invalidateRow` |
| [Recipes](recipes/README.md) | task-sized guides: cached lookups and lists, narrow invalidation, outside writes, opaque statements |

Import the package before the Orm boots: the Orm installs the builder methods of the extensions registered when it
resolves.
