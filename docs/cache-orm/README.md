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
| [Invalidation](02-invalidation.md) | which writes bump which tags, after the commit; `CachedModelInvalidator` for writes the ORM cannot see |
| [The tag log](03-tag-log.md) | `cache_tag_log`, `DbMessageTransport`, its migration per connection, late commits, retention, cost |
| [Guarantees under faults](04-guarantees.md) | how long a stale answer can live, per fault and transport |
| [Recipes](recipes/README.md) | task-sized guides: cached lookups and lists, narrow invalidation, outside writes, opaque statements |

## For other packages

These exports are the seams other packages build on:

| Export | What it is for |
|---|---|
| `TransactionalTagBus` | the base of `DbTagBus`, the older bus of `@spinajs/authn-cache`, `@spinajs/authz-cache` and `@spinajs/tenancy-cache`; writes do not use it |
| `RecentBumps` | the replica guard's record of what the bus delivered to this process: `within(tags, windowMs)` |
| `WriteTagPublisher` | sends tags over the message bus like a write on a connection does: `publish(driver, tags)`, inside a transaction after its commit |
| `DbTagBus.poll()` | reads every tag log once and delivers what other processes appended |
| `DbMessageTransport` | carries the messages of `@spinajs/message-bus`, the tags of writes among them, through the tag log, see [the tag log](03-tag-log.md#messages-of-the-message-bus) |
| `SelectCachePlanner` | `plan(query)`: the cache name, options and tags of a select (`StatementPlan`), or the refusal; `describe(query)`: what it reads |
| `OrmQueryResultCache` | the result cache the Orm consults; a subclass changes how a select is looked up |
| `CacheableModels` | which tables and models the cache tracks: `DI.resolve(CacheableModels).of(Model)`, `.ofTable(table)`, `.all()` |

Exports named neither in this table nor on the pages above serve the package itself and may change in any release, also
those without an `@internal` mark.

Import the package before the Orm boots: the Orm installs the builder methods of the extensions registered when it
resolves.
