# Invalidate the cache after raw SQL or an outside write

The ORM drops cached entries only for the writes it runs. A foreign key that cascades a delete, a trigger, raw SQL, a bulk import tool or another application that shares the database change rows behind its back, and cached reads keep the old rows until their `ttl` ends. Tell the cache what changed with the service `CachedModelInvalidator`.

## When to use

- A foreign key with `ON DELETE CASCADE` or a trigger changes rows of a cacheable table.
- Raw SQL changes rows: `executeSql()`, a driver's `executeOnDb()`, a stored procedure.
- Another service writes to the same database and announces its changes (a queue message, a webhook).
- A nightly import rewrites a table with a tool of the database.

## What you need

- Packages: `@spinajs/cache-orm`, `@spinajs/orm` and a driver
- The changed tables mapped by models declared `@Cacheable()` (see [Cache model lookups and lists](01-cache-lookups-and-lists.md))

## Steps

1. Inject `CachedModelInvalidator`.
2. When you know the changed row, call `row(Model, key)`. On a model with `partitionBy`, pass the row's partition values as the third argument, or the whole table is dropped.
3. When you do not know the rows, call `model(Model)`: every cached read of the table is dropped.
4. Call them inside the transaction that made the change when there is one: they then publish after its commit, like an ORM write.

```ts sample
import { Cacheable, CachedModelInvalidator } from '@spinajs/cache-orm';
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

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
}

export interface InvoiceChanged {
  invoiceId: number;
  customerId: number;
}

@Injectable()
@Singleton()
export class BillingChanges {
  @Autoinject(CachedModelInvalidator)
  protected Invalidator: CachedModelInvalidator;

  /** The billing service changed an invoice in the shared database and published this after its commit. */
  public async onInvoiceChanged(message: InvoiceChanged): Promise<void> {
    // row:invoice:<id>, part:invoice:customer_id=<customer>, any:invoice
    await this.Invalidator.row(Invoice, message.invoiceId, { customer_id: message.customerId });
  }

  public async onCustomerRenamed(customerId: number): Promise<void> {
    // row:customer:<id>, any:customer
    await this.Invalidator.row(Customer, customerId);
  }

  public async afterNightlyImport(): Promise<void> {
    // any:invoice, bulk:invoice
    await this.Invalidator.model(Invoice);
  }

  public async deleteCustomer(id: number): Promise<void> {
    await Customer.transaction(async () => {
      const customer = await Customer.getOrFail(id);
      // The foreign key deletes the customer's invoices; the ORM sees only the customer row.
      await customer.destroy();
      await this.Invalidator.model(Invoice);
    });
  }
}
```

## How it works

- `row()` renders the key the way a cached read renders it (`rowTagKey`), so the tag it bumps is the one a lookup by that key carries. With the partition values it bumps `row:`, `part:` and `any:` of the table, as an `instance.update()` would. A model with `partitionBy` called without a value for each of its columns, or a key or partition value without an exact text (a date, a boolean, a binary value), bumps `any:` and `bulk:`: every entry of the table.
- `model()` bumps `any:<table>` and `bulk:<table>`, like a bulk write.
- Both find the model's connection (also through a connection router) and publish through it: inside a transaction on that connection the bumps wait for its outermost commit and a rollback drops them; outside one they apply at once.
- A model that is not declared cacheable throws `InvalidArgument`: nothing of it is cached, so there is nothing to drop.

See [Writes the ORM cannot see](../02-invalidation.md#writes-the-orm-cannot-see).

## Variations

- **Several processes.** The calls reach every process the transport of the message bus reaches. The default here, `DbMessageTransport`, reaches every process that reads the `cache_tag_log` table of the model's connection; see [The tag log](../03-tag-log.md).
- **Your own tags.** When a raw job changes something you cached under your own `.cache({ tags })`, bump those tags with `cache().invalidate([...])` of `@spinajs/cache`. It applies at once, so call it after the commit.

## Pitfalls

- **Invalidate after the outside commit.** A bump before the other writer commits lets a reader cache the old rows again under the new tag versions. Act on a message the writer sends after its commit.
- **Partition values are needed for a narrow drop.** `row(Invoice, 7)` on a model with `partitionBy` drops every invoice entry. Pass `{ customer_id }` when you have it.
- **Views and stored functions are not tracked.** A model on a view reads as the view's name, which no write names. Invalidate it yourself after writes to the tables behind the view, or do not cache it.
- **The `ttl` is the safety net.** A write nobody announced is visible once the entry's `ttl` ends, at most `cache.maxTtl` (default `'1h'`). Keep `ttl` short on tables that other systems write to.

## See also

- [Invalidation](../02-invalidation.md)
- [Keep cached lists correct after writes](02-keep-cached-lists-correct-after-writes.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Invalidate cached values across worker threads](../../cache/recipes/05-invalidate-across-worker-threads.md)
