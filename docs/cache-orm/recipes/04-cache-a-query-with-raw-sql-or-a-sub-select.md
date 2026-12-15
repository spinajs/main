# Cache a query with a raw condition or a sub-select

The package tags a cached select by reading its compiled statement. A raw SQL fragment, a sub-select or a CTE hides what the statement reads, so `.cache()` on it throws `CacheOpaqueStatement` instead of caching rows that no write would drop. Name the tags yourself with `.cache({ tags })`, and check what the package sees with `readSet()` and `cacheTags()`.

## When to use

- A report filters by an expression (`Total * 1.23 > ?`) or a database function the query builder has no method for.
- A list is filtered by a sub-select on another table: invoices of the customers in one country.
- `.cache()` threw `CacheOpaqueStatement` and you want to know why, or which tags an entry would carry.

## What you need

- Packages: `@spinajs/cache-orm`, `@spinajs/cache`, `@spinajs/orm` and a driver
- Every table the statement reads mapped by a model declared `@Cacheable()`, the hidden ones too (see [Cache model lookups and lists](01-cache-lookups-and-lists.md))

## Steps

1. Find the tables the statement reads that the package cannot see: the table of a sub-select, the tables a raw fragment or a function reads.
2. Name `anyTag(table)` of each of them in `.cache({ tags })`. Every ORM write to a cacheable table bumps its `any:` tag, so the entry is dropped by any write there. The tags of the tables the package does see are added for you.
3. While you build the statement, print `readSet()` and `cacheTags()` to see what the package reads from it.

```ts sample
import '@spinajs/cache-orm';
import { anyTag } from '@spinajs/cache';
import { Cacheable } from '@spinajs/cache-orm';
import { Connection, Model, ModelBase, Primary, sql, toRawQuery } from '@spinajs/orm';

@Connection('default')
@Model('customer')
@Cacheable()
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  public Country: string;
}

@Connection('default')
@Model('invoice')
@Cacheable({ partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Total: number;
}

export async function invoicesOfCountry(country: string) {
  const customers = Customer.query().select('Id').where('Country', country);
  // The sub-select reads customer: a renamed or moved customer must drop this entry too.
  return await Invoice.query().whereIn('customer_id', customers).cache({ ttl: '5m', tags: [anyTag('customer')] });
}

export async function invoicesAboveGross(minimum: number) {
  // The fragment reads only invoice columns: its own tag says the statement depends on nothing else.
  return await Invoice.where(toRawQuery(sql`Total * 1.23 > ${minimum}`)).cache({ ttl: '5m', tags: [anyTag('invoice')] });
}

export async function explainCaching(customerId: number) {
  const query = Invoice.where('customer_id', customerId);
  return {
    // { tables: [{ table: 'invoice', kind: 'part', column: 'customer_id', values: ['<id>'] }], opaque: false }
    reads: query.readSet(),
    // ['part:invoice:customer_id=<id>', 'bulk:invoice']: every column may name a partition here
    tags: query.cacheTags(),
    // a hash of the connection, the compiled SQL, its bindings and the session settings
    key: await query.cacheKey(),
  };
}
```

## How it works

- `readSet()` compiles the select and lists each table it reads: `row` for a lookup by the one-column primary key, `part` for a top-level `column = value` or `column IN (values)`, `any` otherwise; every joined table is `any`. It sets `opaque` when the statement holds a raw fragment, a sub-select (`whereExist`, `whereIn` with a query), a CTE, a lazy statement or a relation it does not know.
- `cacheTags()` turns the read set into tags, and returns `undefined` for an opaque one. Without options every column may name a `part:` tag; a cached select allows only the model's `partitionBy` columns, so pass `{ partitions: (table) => [...] }` to see the same tags.
- `cacheKey()` is the key of the entry before a named cache adds its own segments. `.cache()` keys the entry after the query middlewares ran, so a filter a middleware adds changes the real key.
- `.cache()` on an opaque statement with `tags` caches it under the tags of the tables the package sees plus yours. Without `tags` it throws `CacheOpaqueStatement`, naming the line that called `.cache()`.

The full list of what is opaque and what is refused: [Reads](../01-reads.md#what-a-select-reads) and [What is refused](../01-reads.md#what-is-refused).

## Variations

- **Run opaque statements uncached instead of throwing.** With `cache.orm.onOpaque` set to `'skip'`, `.cache()` on an opaque statement without `tags` runs it against the database and counts `cache.skip` with the reason `opaque`. Use it while you migrate a code base; a thrown error shows you each such statement.

```json
{ "cache": { "orm": { "onOpaque": "skip" } } }
```

- **Inspect any select.** `readSet()`, `cacheTags()` and `cacheKey()` work on every select builder, with or without `.cache()`. Other caching code can use them to tag its own entries the way the ORM does.

## Pitfalls

- **Only cacheable tables are bumped.** A named `any:` tag is bumped by ORM writes to the table of a `@Cacheable` model. A sub-select on a table no model declares cacheable is not checked, and its writes drop nothing: declare that model `@Cacheable()` (without a `ttl` it is only tracked).
- **Name every hidden table.** A missing tag is a stale entry until its `ttl`, never an error. When in doubt, name `anyTag` of each table the SQL mentions.
- **Principal-scoped statements cannot be tagged.** A statement scoped by authz's `.accessible()` and its siblings throws `CacheOpaqueStatement` also with `tags`.
- **Join conditions a query middleware adds are not seen.** A condition `QueryMiddleware.onJoin()` adds to a join's `ON` is built each time the SQL is built; if it reads another table, name that table's tag yourself.

## See also

- [Reads](../01-reads.md)
- [Cache model lookups and lists](01-cache-lookups-and-lists.md)
- [Reuse query conditions with scopes and extensions](../../orm/recipes/07-reuse-query-conditions.md)
- [SQL helpers](../../orm/17-sql-helpers.md)
