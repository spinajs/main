# `@spinajs/cache-orm`

The query cache of the ORM. It keeps the rows of selects in `@spinajs/cache` and drops them when the ORM writes the rows they were read from, in every process. Nothing is cached unless a select calls `.cache()` or its model declares a `ttl`.

## Install

```sh
npm install @spinajs/cache-orm
```

Import the package in the application entry **before the Orm boots**: the Orm installs `.cache()` and the result cache when it resolves. Then run the migrations. The package adds the table `cache_tag_log`, which carries invalidations to the other processes; a second connection with cacheable models needs [a migration of its own](03-tag-log.md#the-migration).

## Features

| Feature | What it does |
| --- | --- |
| [Reads](01-reads.md) | Cache lookups by key and lists, see what a select reads and why one is refused |
| [Invalidation](02-invalidation.md) | See which entries each write drops, and drop entries after raw SQL |
| [The tag log](03-tag-log.md) | Carry invalidations to other processes through a table of the database |
| [Guarantees under faults](04-guarantees.md) | See how long an old answer can live after a crash or an outage |
| [Recipes](recipes/README.md) | Cache lookups and lists, keep lists correct, cache a query with raw SQL |

## Quick start

```ts sample
import '@spinajs/cache-orm';
import { Cacheable } from '@spinajs/cache-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoice')
@Cacheable({ ttl: '10m', partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;
}

export async function read() {
  // Cached for 10 minutes by the ttl of the model, tagged row:invoice:17.
  const invoice = await Invoice.get(17);
  // Cached because it asks, tagged part:invoice:customer_id=5.
  const list = await Invoice.where('customer_id', 5).orderBy('Id').cache({ ttl: '5m' });
  return { invoice, list };
}

export async function markPaid(invoice: Invoice) {
  invoice.Status = 'paid';
  // Drops the lookup of this invoice and the lists of its customer. Lists of other customers stay.
  await invoice.update();
}
```

## Not in this package

No store: the rows go to a cache of [`@spinajs/cache`](../cache/README.md), in memory or in Redis. No cache of whole HTTP replies: see [`@spinajs/cache-http`](../cache-http/README.md). Raw SQL and writes of other applications are not seen: [tell the cache about them](02-invalidation.md#writes-the-orm-cannot-see).

## For other packages

These exports are the seams other packages build on:

| Export | What it is for |
|---|---|
| `OrmQueryResultCache` | the result cache the Orm consults; a subclass changes how a select is looked up. Override `lookup()`; `this.Planner` describes the select, and `await this.guardReplica(query, tags)` sends it to the primary when one of the tags was just invalidated |
| `SelectCachePlanner` | `plan(query)`: the cache name, options and tags of a select (`StatementPlan`), `undefined` when it is not cached; a refusal is thrown. `describe(query)`: what it reads |
| `CacheableModels` | which tables and models the cache tracks: `DI.resolve(CacheableModels).of(Model)`, `.ofTable(table)`, `.all()`; `.readTags(readSet.tables)` answers the `tags` of a read, its `tables`, and the `untracked` ones no model declares cacheable |
| `DbMessageTransport` | carries the messages of `@spinajs/message-bus`, the tags of writes among them, through the tag log, see [the tag log](03-tag-log.md#messages-of-the-message-bus); `poll()` reads every tag log once and delivers what other processes appended |

- Register a subclass of `OrmQueryResultCache` as `QueryResultCache` before the Orm boots, and only one: see [Failures](01-reads.md#failures).
- Code that plans or describes a select itself must check `query.Context.principalScopes`: `describe()` does not tell that the rows depend on the current user.
- Exports named neither in this table nor on the pages above serve the package itself and may change in any release, also those without an `@internal` mark.

## Related packages

- [`@spinajs/orm`](../orm/README.md): caches nothing itself. It has the [seams a query cache plugs into](../orm/27-query-result-cache.md).
- [`@spinajs/cache`](../cache/README.md): the caches, stores, tags and time limits the entries live by.
- [`@spinajs/message-bus`](../message-bus/README.md): carries the tags of a write to the other processes.
- [`@spinajs/cache-redis`](../cache-redis/README.md): one store for all processes, and a transport that needs no polling.
- [`@spinajs/tenancy-cache`](../tenancy-cache/README.md): puts the tenant into the key of every entry.
