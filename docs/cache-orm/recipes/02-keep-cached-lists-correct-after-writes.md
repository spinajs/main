# Keep cached lists correct after writes

Cached reads are only useful when a write drops exactly the entries it made wrong, and no more. You write no invalidation code: every write the ORM makes to a `@Cacheable` table bumps tags after its commit. What you control is how narrow those bumps are: `partitionBy` and the way you write decide whether one customer's change drops one list or every cached read of the table.

## When to use

- Lists are cached per customer, per project or per tenant, and a write to one of them must not empty the cache of all the others.
- Writes run in transactions, and a cached read must never see an entry dropped before the commit or kept after it.
- You want to see which tags a write bumps, in a test or while you tune `partitionBy`.

## What you need

- Packages: `@spinajs/cache-orm`, `@spinajs/cache`, `@spinajs/message-bus`, `@spinajs/orm` and a driver
- Models declared `@Cacheable()` and lists cached with `.cache()` (see [Cache model lookups and lists](01-cache-lookups-and-lists.md))

## Steps

1. Name the columns your cached lists filter by in `partitionBy`. A list filtered by `customer_id = 5` is then tagged `part:invoice:customer_id=5`, and only a write to a row of customer 5 drops it.
2. Write through loaded models when you can. `instance.update()`, `instance.destroy()` and `save()` know the row's key and its partition values, old and new, so they bump only that row and those partitions.
3. Accept that a write whose rows the ORM does not know drops the whole table: a bulk `update().where(...)` or `destroy()` by a condition, an upsert, a truncate.
4. Put related writes in one transaction. The bumps wait for the outermost commit and are dropped by a rollback.

```ts sample
import '@spinajs/cache-orm';
import { Cacheable } from '@spinajs/cache-orm';
import { DI } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoice')
@Cacheable({ partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;
}

export async function payInvoice(id: number): Promise<void> {
  const invoice = await Invoice.getOrFail(id);
  invoice.Status = 'paid';
  // row:invoice:<id>, part:invoice:customer_id=<customer>, any:invoice
  await invoice.update();
}

export async function moveInvoice(id: number, toCustomer: number): Promise<void> {
  await Invoice.transaction(async () => {
    const invoice = await Invoice.getOrFail(id);
    invoice.customer_id = toCustomer;
    // Both customers' lists are dropped: the old and the new partition value.
    await invoice.update();
  });
  // The bumps were applied when transaction() committed, before it returned.
}

export async function payAllOf(customerId: number): Promise<void> {
  // The rows are not known: any:invoice and bulk:invoice drop every cached read of the table.
  await Invoice.update({ Status: 'paid' }).where('customer_id', customerId);
}

/** Calls `onBumps` with the tags of every invalidation this process sees; returns the unsubscribe function. */
export function watchBumps(onBumps: (tags: readonly string[]) => void): () => void {
  const bus = DI.resolve(MessageBus);
  return bus.subscribe(({ tags }) => onBumps(tags), () => undefined);
}
```

## How it works

A query middleware of the package runs after every write. It derives the tags from what the write already held (the model's key and loaded partition values, the insert's payload, the keys the connection reported) and never reads a row to find them.

| Write | Tags it bumps |
| --- | --- |
| `instance.update()`, `instance.destroy()`, `save()` of a loaded row | `row:` of the key, `part:` of the old and new partition values, `any:<table>` |
| insert whose keys are known (in the payload, or reported by the connection for every row: [which inserts report keys](../02-invalidation.md#keys-of-an-insert)) | `row:` of each key, `part:` of its partition values, `any:<table>` |
| `Model.update(...).where(key, v)`, `Model.destroy(v)` on a model without `partitionBy` | `row:` of the keys, `any:<table>` |
| any other write: bulk updates and deletes, inserts whose keys are not known, upserts, truncate, schema changes, rows loaded without their partition columns, an update of the primary key | `any:<table>`, `bulk:<table>` |

Every `row:` and `part:` entry also carries `bulk:<table>`, and every other cached read carries `any:<table>`. So a narrow write drops the lists that are not partitioned (`any:`) and keeps the other partitions; a blind write drops everything of the table.

Inside a transaction the bumps are written to the tag log, queued with the driver's `Transactions.afterCommit()` and applied when the outermost transaction commits, before `transaction()` returns. A rollback drops them, and so does the rollback of a savepoint they were queued in. A message that cannot be sent is counted (`messageBus.publishFailed`) and does not fail the write, except inside a transaction whose tag log cannot be written. Full table and rules: [Invalidation](../02-invalidation.md).

## Variations

- **Several partition columns.** `partitionBy: ['tenant_id', 'customer_id']` lets a list be cached by either column. The first `column = value` or `column IN (...)` term at the top level of the `WHERE` that names a declared column wins.
- **Tags of your own on top.** `.cache({ ttl: '5m', tags: ['report:monthly'] })` adds a tag you can bump yourself with `cache().invalidate(['report:monthly'])` from `@spinajs/cache`, for example when an import job finishes.
- **Several processes.** The transport of this package, `DbMessageTransport`, writes the tags to the `cache_tag_log` table and every process reads it. A write in one process drops the entries of the others within one poll (`cache.orm.tagLog.pollMs`, one second by default). Every connection with cacheable models needs that table; see [The tag log](../03-tag-log.md).

## Pitfalls

- **A partitioned model and a write by key.** On a model with `partitionBy`, `Invoice.update({...}).where('Id', 7)` and `Invoice.destroy(7)` do not know the row's `customer_id`, so they drop the whole table. Load the row and call `update()` or `destroy()` on it when the table is hot.
- **Rows loaded without their partition columns.** A model loaded by a select that left out `customer_id` and then updated has no partition value to name, and its write is blind. Load the partition columns of rows you are going to write.
- **`Transactions.afterCommit()` callbacks run in order.** A cached read in a callback you queued before the write runs before the write's bumps and may get the old entry. Queue it after the write, or call `onPrimary()` on it: a select on the primary never uses the cache.
- **Writes outside the ORM are invisible.** Raw SQL, triggers, cascades of a foreign key and other applications bump nothing. Name them yourself: [Invalidate the cache after raw SQL or an outside write](03-invalidate-after-raw-sql.md).

## See also

- [Invalidation](../02-invalidation.md)
- [Cache model lookups and lists](01-cache-lookups-and-lists.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
