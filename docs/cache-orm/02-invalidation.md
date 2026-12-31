# Invalidation

Every write the ORM makes to the table of a `@Cacheable` model bumps tags after its transaction commits. A write to
any other table bumps nothing and costs one lookup.

| Write | Tags it bumps |
|---|---|
| `instance.update()`, `instance.destroy()`, `save()` of a loaded row | `row:<table>:<key>`, `part:` of the row's old and new partition values, `any:<table>` |
| insert whose keys are known: given in the payload, or reported by the connection for every row ([which inserts report keys](#keys-of-an-insert)) | `row:` of each key, `part:` of its partition values, `any:<table>` |
| `Model.update(...).where(key, v)`, `Model.destroy(v)` on a model without `partitionBy` | `row:` of the keys, `any:<table>` |
| with `cache.orm.bulkWrites: 'capture'`: `Model.update(...).where(...)`, `Model.destroy().where(...)`, and a `WHERE` on the key of a model with `partitionBy` | `row:` of each row the write capture read, `part:` of their old and new partition values, `any:<table>` ([Bulk writes through the write capture](#bulk-writes-through-the-write-capture)) |
| any other write: bulk updates and deletes, inserts whose keys are not known, upserts, truncate, schema changes, rows loaded without their partition columns, a partition value without an exact text (`'05'`, a boolean, a date, a raw expression, a column left to its default), an update that sets the primary key, a write with a `whereOnJoin()` condition | `any:<table>`, `bulk:<table>`: every entry of the table |

A `row:` or `part:` entry also carries `bulk:<table>`; a list of one customer's invoices therefore survives a change to
another customer's invoice, and a lookup by key survives a change to another row. With the default
`bulkWrites: 'table'` no write reads a row to find its tags: they come from what the code that issued the write
already held. Do not put a [`@Translate()`](../intl-orm/01-translatable-models.md) column in `partitionBy`: a row
loaded in another language holds the translation, not the partition value of its table row.

An update or a delete that changed no row bumps nothing. An insert always bumps.

### Keys of an insert

A key the database generates is known only when the driver reports it. An insert built without a model never has one.

| Driver | Reports the keys of |
|---|---|
| SQLite, Postgres | every row a model inserts, through `RETURNING` ([SQLite](../orm-sqlite/05-inserts-and-upserts.md), [Postgres](../orm-postgres/03-queries-and-inserts.md)) |
| MySQL | one row, and the rows of a plain insert of several rows when the driver can prove them ([rules](../orm-mysql/04-inserts-and-generated-keys.md#which-keys-an-insert-reports)) |
| SQL Server | one row ([rules](../orm-mssql/04-inserts-and-upserts.md#inserted-keys)) |

On every driver the keys count as unknown when only some rows of a batch carry one, or when an insert-or-ignore of
several rows skipped a row.

An insert without known keys drops every entry of its table. To avoid it, insert the rows one at a time through the
model, or give the keys of all rows in the payload. A table with a composite key needs no reported key: no read is
tagged with such a row, so its insert bumps the partitions and `any:<table>`.

## After the commit

Inside a transaction the bumps wait for the outermost commit. A rollback drops them; a savepoint that rolls back drops
the ones queued inside it. Outside a transaction they apply when the statement returns.

The tags are a message on the [message bus](../message-bus/README.md); `messageBus.transport` decides how it reaches the
other processes. With `DbMessageTransport`, the default while this package is the only one with a transport, the message
is a part of the write's transaction ([The tag log](03-tag-log.md)). With any other transport it is sent after the commit.

A message that cannot be sent is counted (`messageBus.publishFailed`). Tags that cannot be worked out, and a message that
`DbMessageTransport` cannot write, are counted as `cache.error` with `op: 'publish'`. None of them fails the write, with
one exception: a message that `DbMessageTransport` cannot write inside the write's transaction fails that transaction.

`Transactions.afterCommit()` callbacks run in the order they were queued, outside the transaction. A cached read in a callback you
queued before the write runs before the write's bumps and may get the old entry: queue it after the write, or call
`onPrimary()` on it.

## Writes the ORM cannot see

Raw SQL through `executeSql` or a driver's `executeOnDb`, another application and triggers bypass the ORM. Tell the
service `CachedModelInvalidator` what they changed:

```ts
@Autoinject(CachedModelInvalidator)
protected Invalidator: CachedModelInvalidator;
```

| Call | Tags |
|---|---|
| `Invalidator.model(Invoice)` | every entry of the table |
| `Invalidator.row(Customer, 1)` | the row (a model without `partitionBy`) |
| `Invalidator.row(Invoice, 1, { customer_id: 5 })` | the row and its partition; without the partition values, the whole table |

Both publish like a write: inside a transaction, after its commit, and with `DbMessageTransport` a failed append to the
tag log fails that transaction with `CacheTagLogWriteFailed`. A model that is not declared cacheable throws
`InvalidArgument`. A model whose connection the Orm does not have throws `OrmConnectionMissing`, and any model throws
`OrmNotResolved` before the Orm created its connections. Every entry also has a TTL, capped by `cache.maxTtl`.

## Bulk writes through the write capture

By default a bulk update or delete drops every entry of its table, because no write reads a row to find its tags.
With `cache.orm.bulkWrites: 'capture'` the ORM's [write capture](../orm/25-write-capture.md) reads the rows such a
statement reaches, once for every observer, and the cache bumps only their row and partition tags:

```json
{ "cache": { "orm": { "bulkWrites": "capture" } } }
```

```ts
await Invoice.update({ status: 'void' }).where('due', '<', cutoff);
// 'table':   any:invoice, bulk:invoice
// 'capture': row:invoice:40, row:invoice:41, part:invoice:customer_id=5, any:invoice
```

What it costs, per bulk update or delete of a `@Cacheable` model that reaches n rows: a transaction around it when
none is open, a locking key select, a read of the rows before the statement and one after it (each one statement per
500 rows), and one tag-log row per bumped tag (about n). Every key and partition value of those rows is held in
memory until the transaction ends, and nothing bounds n: `db.WriteCapture.MaxRows` switches this setting off instead
of limiting it. Keep `'table'` if the application runs bulk writes over a large part of a table. Two writers that
lock the same rows in another order can deadlock.

The capture limits such a statement to the rows its key select read and locks them until the commit, so the
statement changes no row the cache did not read. The cache bumps every row read: a row the statement left alone (a
condition an access list added, a value that was already set) costs a cache miss, never a stale answer.

The write stays whole-table when:

- `db.WriteCapture.MaxRows` is set: above the limit the capture would fail the write;
- `db.WriteCapture.Required` lists any table: the cache never takes a write that list could refuse;
- the connection's dialect cannot lock the rows a select reads (`supportsRowLocks`; PostgreSQL, MySQL, SQL Server
  and SQLite all can): the rows read would not be the rows the statement changes;
- the model's key has several columns, or a `partitionBy` column is not a column of the table;
- the update writes the primary key;
- the statement's count of affected rows does not fit the rows the capture read: for an update more than it read,
  or fewer than the rows whose read values changed (a trigger); for a delete not the number of them that are gone;
  it reached a key without text; a partition value has no exact text.

With `'capture'` the ORM capture can refuse a bulk write that `'table'` lets through: one whose keys have no key
text (bytes, such as a MySQL `BINARY(16)` uuid) and number more than the connection binds in one statement, or a key
the connection returns as a number above 2^53. Keep `'table'` for such models.

What it does not see: rows the database changes by itself. A bulk delete of a table with a self-referencing
`ON DELETE CASCADE`, or a bulk write whose trigger changes other rows of the same table, drops every entry of the
table with `'table'` and only the rows the capture read with `'capture'`. For such a table keep `'table'`, or call
`CachedModelInvalidator.model(Model)` after the write. The setting is one switch for every `@Cacheable` model.

Writes whose rows are known already (instance writes, unit-of-work saves, inserts, a `WHERE` on the key of a model
without `partitionBy`) are not read. An instance write whose rows cannot be named from what it holds (a row loaded
without its partition column, a partition value without an exact text) is read like a bulk write. Upserts and truncate stay whole-table. A statement built without a model is not
read by the capture and gets the tags of the rules above; raw SQL is not seen at all: call
`CachedModelInvalidator.model(Model)` after it.
