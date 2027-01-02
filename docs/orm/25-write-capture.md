# Write capture

The write capture reads the rows an insert, update or delete reaches, before and after the statement, and hands them to every registered `WriteObserver` that asks for them. Row history (`@spinajs/orm-history`) and the authz column changelog are built on it. The capture stores nothing and does not know who made the change: that is the observer's business.

Without an observer interested in a statement, the capture adds no read and no transaction to it. It covers writes that go through a model. A write that goes past its model never reaches an observer, see [What the capture does not see](#what-the-capture-does-not-see).

Use an observer to react to the rows a write changed, from a model instance or from a statement such as `Model.update(data).where(...)`. To refuse or change such a statement, use a bulk hook ([Model hooks](26-model-hooks.md#bulk-hooks)) or a `QueryMiddleware`; a bulk hook gets no rows.

## An observer

An observer is a class registered under `WriteObserver`:

```ts sample
import { Injectable } from '@spinajs/di';
import { ModelBase, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';

class Invoice extends ModelBase {}

@Injectable(WriteObserver)
export class InvoiceStatusLog extends WriteObserver {
  interest(statement: WriteStatement): CaptureInterest | undefined {
    if (statement.model !== Invoice) return undefined;
    // An update that leaves the status alone cannot change it.
    if (statement.kind === 'update' && !('status' in (statement.query.Value ?? {}))) return undefined;
    return { columns: ['status'], transactional: true };
  }

  async observe(write: CapturedWrite): Promise<void> {
    for (const row of write.rows) {
      if (row.before?.status !== row.after?.status) {
        console.log(`${write.kind} invoice ${row.id}: ${String(row.before?.status)} -> ${String(row.after?.status)}`);
      }
    }
  }
}
```

| `WriteObserver` member | When it runs | What it does |
| --- | --- | --- |
| `interest(statement)` | Synchronously, once per insert, update and delete of a model. | Answers `undefined` for a statement it does not care about, or a `CaptureInterest`. |
| `prepare?(statement)` | Before any capture read, inside the transaction. | Throwing aborts the statement. |
| `observe(write)` | After the statement. | Gets the rows. Throwing rejects the write and rolls it back inside a transaction. Without one the statement has already committed. |
| `keepsHistory?` | Read by other packages. | `true` for an observer that keeps a durable history, see [Observers that keep a history](#observers-that-keep-a-history). |

`WriteStatement`:

| Field | Meaning |
| --- | --- |
| `kind` | `'insert'`, `'update'` or `'delete'` (type `CaptureKind`). It narrows `query`. |
| `query` | The statement's `InsertQueryBuilder`, `UpdateQueryBuilder` or `DeleteQueryBuilder`, so `query.Value` of an update needs no cast. |
| `model` | The model class. |

`CaptureInterest`:

| Field | Meaning |
| --- | --- |
| `columns` | The columns to read. `'*'` reads the whole row. The primary key is always read. |
| `transactional` | `true` asks for one transaction around the reads, the statement and every observer. |
| `unrecorded?` | Columns a history-keeping observer reads but does not keep. The capture ignores it. |

`CapturedWrite` is the `WriteStatement` plus:

| Field | Meaning |
| --- | --- |
| `driver` | The driver the statement ran on, inside its transaction when one is open. |
| `rows` | One `RowChange` per row the statement reached, unchanged rows included. |
| `unknownKeys` | `true` when the rows of an insert or upsert cannot be known. `rows` is then empty. |
| `keylessRows` | How many reached rows are missing from `rows` because their primary key has no text, see [Row ids](#row-ids). |

A `RowChange` has the primary key as text (`id`), `before` (`undefined` when the row did not exist) and `after` (`undefined` when the row is gone). Both are `CapturedRow` objects with the columns the observer asked for plus the primary key. The values are what the driver returned: no converter runs on them.

An observer that must see every row refuses a write with `unknownKeys` or with `keylessRows > 0`, or records that rows are missing.

### An observer for some writes

An observer registered with a `when` condition is built and asked only for the statements the condition accepts. `when` gets the same `WriteStatement` as `interest()`:

```ts sample
import { Injectable } from '@spinajs/di';
import { ModelBase, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';

class Invoice extends ModelBase {}

@Injectable(WriteObserver, { when: (statement: WriteStatement) => statement.model === Invoice && statement.kind !== 'insert' })
export class InvoiceChanges extends WriteObserver {
  interest(): CaptureInterest {
    return { columns: '*', transactional: true };
  }

  async observe(write: CapturedWrite): Promise<void> {
    console.log(`${write.kind} of ${write.rows.length} invoice(s)`);
  }
}
```

- `when` says which statements an observer is for. `interest()` answers the columns and the transaction, and may still return `undefined` for what only the builder's values decide (`query.Value` of an update).
- Keep `when` pure. Read only `model`, `kind` and what is known when a model is declared, never the values or conditions of `query`: it may run more than once for one statement, before and after other middlewares changed the builder.
- An observer registered through a factory or marked `@NewInstance()` is built again for each statement it is asked about.
- A condition that throws fails the statement before anything is read.
- A package that asks the observers of a statement itself resolves `Array.ofType(WriteObserver).for(statement)`. `writeStatementOf(query)` turns a builder into the `WriteStatement`, or `undefined` when the builder writes no model rows.

### Observers that keep a history

`keepsHistory: true` says that an observer keeps a durable history of the rows it takes. The capture does not read it. A package that must not let a write go unrecorded looks for such an observer, as `@spinajs/authz-orm` does under `authz.orm.requireHistory` ([Declaring access resources](../authz-orm/04-access-resources.md#writes-that-must-reach-the-history)).

- Such a package calls `interest()` itself, so it may run more than once for one statement.
- The recorded columns are the interest's `columns` minus its `unrecorded`. Set `unrecorded: []` when every column is kept. Without `unrecorded`, the package counts the observer as recording no column.
- Outside a transaction the capture asks the observers before any `beforeQueryExecution` hook runs. Register a history before the statement, not in such a hook.

## What is read, and when

`WriteCaptureMiddleware` is a query middleware at order 91. It asks every observer once per statement and reads for all of them together: the columns are the union of what they asked for. When any of them asks for a transaction and none is open on the connection, the before read, the statement, the after read and every `observe()` run in one.

| Statement | Before the statement | After the statement |
| --- | --- | --- |
| update | one key select with the statement's where clauses (soft-deleted and archived rows included), then the rows by key | the same keys |
| delete | as for an update | the same keys; skipped when `RowsAffected` equals the number of keys |
| insert | nothing | the keys the insert wrote |
| upsert (`orIgnore`, `orReplace`, `onDuplicate`) | the rows that hold a value it supplies for a conflict column | the same rows by key, and the rows that hold its conflict values |

A soft delete is an update of the deleted-at column and reaches the observers as one.

- The reads run on the statement's own connection and in its database, inside its transaction. They never go to a [read replica](24-read-replicas.md).
- Keys are read in chunks of 500.
- The key select runs through `CaptureReadScope`. By default it runs as it is. `@spinajs/authz-orm` registers a scope that runs it as `SYSTEM`, so row-level filters do not hide rows the write reaches. To replace it, register your own class: `DI.register(MyScope).as(CaptureReadScope)`. `captureReadScope()` returns the one in use.

These helpers serve observers and their tests:

| Function | Returns |
| --- | --- |
| `writeTargetKeys(query, pk, limit?)` | The keys an update or delete reaches. |
| `upsertKeys(query, pk)` | The keys an upsert supplies, `[]` for a plain insert. |
| `insertedKeys(query, result, pk)` | The keys an insert wrote, or `undefined` when the driver did not report them. |
| `supportsRowLocks(driver)` | Whether a select on the connection may call `forUpdate()` and `forShare()`. |

### Row ids

`RowChange.id` is the text of the primary key:

- A string, a safe integer or a bigint is its own text. `idText(value)` of `@spinajs/util` gives the same text.
- Any other value is named through the key column's converter, when the converted text turns back into exactly the same value. A `@Uuid()` key stored as 16 bytes is named by the dashed uuid.
- A key with no text (bytes without such a converter, a date, a number outside the safe integer range) gives no `id`. The row is counted in `keylessRows` instead.

### Upserts

An upsert may update or replace a row through another column than the primary key. The capture looks for such rows by every column the upsert can conflict on:

- its primary key and every single-column unique index of the table, read with `schema().tableIndexes()`;
- only the named column for `onDuplicate(column)` on PostgreSQL and SQLite, where any other conflict fails the statement.

The capture cannot find the rows, and reports `unknownKeys: true`, when:

- the table has a unique index over several columns, or with an expression or a prefix part;
- `onDuplicate(...)` names several columns, on a database other than MySQL;
- a supplied conflict value has no key text (a date, a boolean, bytes).

The index list is kept until the ORM reloads the table's columns. A unique index added past the ORM (raw DDL, another process) is not seen until then.

## Concurrent writers

Inside a transaction the reads of an update or delete lock the rows (`SELECT ... FOR UPDATE`; `WITH (UPDLOCK, ROWLOCK)` on MSSQL; SQLite locks the whole database for a write). So the before values are the ones the statement overwrites.

The capture then confines the statement to the rows it read: it adds `AND <primary key> IN (<the keys read>)`. **A row another transaction commits into the statement's where clause after the key select is not changed by the statement.** The statement acts as if it ran at the moment of its key select, and the observers see exactly the rows it changed.

- The locks are taken earlier than the statement would take them and held until the commit. Two writers that lock the same rows in another order can deadlock here. On MSSQL more than about 5,000 row locks become a table lock.
- The key select may read, lock and report rows the statement leaves alone: it does not know the `LIMIT` of a delete, nor conditions a middleware after order 91 adds. They reach the observers as unchanged rows.
- An upsert is neither locked nor confined. A row that starts to conflict after the before read is reported as inserted, though the upsert updated it.
- A query middleware ordered last (`Number.MAX_SAFE_INTEGER`) adds the key list. Do not remove where clauses after it.
- Without a transaction the reads and the statement commit one by one. Other writers can change the rows in between, and an observer that throws cannot undo the statement. Ask for `transactional: true` unless this is acceptable.

## Read replicas

Every read of the capture stays on the primary, also for an observer that asks for no transaction.

## Limits

`db.WriteCapture.MaxRows` (default `0`, no limit) refuses a captured statement that reaches more rows with `WriteCaptureLimitExceeded`, before it runs:

```json
{ "db": { "WriteCapture": { "MaxRows": 10000 } } }
```

The rows of an update or delete are those the key select finds; of an insert those it supplies; of an upsert also those its conflict values reach.

An upsert is also refused after it ran, when the read after it finds more rows than the limit. In the capture's own transaction that rolls it back. In the caller's transaction only the caller's rollback undoes it, and without a transaction it has already committed.

Code that changes many rows splits them with `captureBatch(size)`: it returns `size`, or `MaxRows` when that is lower.

```ts
for (const part of chunk(ids, captureBatch(500))) await Invoice.destroy().whereIn('id', part);
```

Other limits:

- The model needs a single-column primary key. A captured write of a model with a composite key throws `InvalidOperation`: `write capture: <Model> needs a single-column primary key, it has <n>`.
- An insert whose generated keys the driver does not report reaches the observers with `unknownKeys: true`. Which inserts report keys depends on the connection package: [MySQL](../orm-mysql/04-inserts-and-generated-keys.md), [MSSQL](../orm-mssql/04-inserts-and-upserts.md), [SQLite](../orm-sqlite/05-inserts-and-upserts.md).
- An update that writes the primary key reports the old key with `after: undefined` and does not report the row under its new key. An observer that records by primary key refuses such updates itself.
- A captured update or delete that reaches an integer key above JavaScript's safe range, read as a number, throws `InvalidOperation` before it is sent: the number may be rounded and could name another row. SQLite reads such keys as numbers, and so does MySQL with `supportBigNumbers` off.
- An update or delete with more keyless rows than one statement may bind values (`MaxBindings`) throws `WriteCaptureLimitExceeded`.

## Tables that must be observed

`db.WriteCapture.Required` lists table names. An insert, update or delete of a listed table is refused with `WriteCaptureRequired` (an `InvalidOperation`) when no observer takes it. The list is empty by default, and an empty list refuses nothing.

```json
{ "db": { "WriteCapture": { "Required": ["invoice", "invoice_line"] } } }
```

Use it for a record that must be complete while only some processes load the observer that keeps it. A worker or a command that writes the table without that package fails on its first write, instead of writing rows the record never sees:

```text
write capture: Invoice writes invoice, a table db.WriteCapture.Required lists, and no WriteObserver takes this update; load the package that observes invoice in this process or take the table off the list
```

What satisfies the list:

- **Any observer that takes the statement satisfies it**, whatever it keeps. With `invoice` listed and `Invoice` marked `@AccessResource`, a process with `@spinajs/authz-orm` but without `@spinajs/orm-history` writes invoices without refusal and without history. List a table only where the intended observer is the only one that takes its writes.
- The question is asked per statement. The `InvoiceStatusLog` above skips an update without `status`, so with `invoice` listed that update is refused. List a table only when its observer takes every write of it.

How names are compared:

- Without case, on every connection, by the table part only: `invoice`, `public.invoice`, `"public"."invoice"` and `[dbo].[invoice]` all name `invoice`.
- At boot the ORM warns about each listed name that no registered model has, so a misspelt name is reported.
- A key under `db.WriteCapture` other than `MaxRows` and `Required` fails the configuration check, and so does a `Required` that is not a list or has an empty name.
- When two configuration sources set the list, the later one replaces the earlier. Write the whole list in one place.

What else is refused for a listed table, with the message `write capture: an insert of invoice, a table db.WriteCapture.Required lists, does not go through the table's model, …`:

- a builder without a model: `driver.insert().into('invoice')`, `driver.update().in('invoice')`, `driver.del().from('invoice')`, `driver.truncate('invoice')`;
- `Invoice.truncate()`;
- a model builder pointed at the table with `into()`, `in()` or `from()`. Any name that differs from the model's table name counts, case and quotes included;
- a write past a model that names no table, or a name the check cannot read, while the list names any table.

A write is refused before it is sent, so no row changes.

Raw SQL (`driver.schema().raw()`, `executeSql()`, `RawQuery`, `driver.executeOnDb()`), schema builders, cascades and triggers pass. Raw SQL is the one deliberate way to write a listed table that nobody records.

Framework tables written past a model fail once you list them:

| Table | What fails |
| --- | --- |
| a table leased with `RowLease` of `@spinajs/durable` | `claim()`, `renew()` and `release()` |
| `user_sessions` of `@spinajs/session-provider-db` | `DbSessionStore.truncate()`; use `DbSession.destroy().where(...)` |
| `authz_version` of `@spinajs/authz-rbac` | every write of its database assignment, link and rule stores |
| `email_verification_*` of `@spinajs/email-verification-orm` | its store |
| the ORM's migration and migration lock tables | migrations |

## What the capture does not see

Only statements built on a model reach the capture. It does not see:

- builders without a model: `driver.insert()`, `driver.update()`, `driver.del()`, `driver.truncate()`, `Model.truncate()`;
- a model builder pointed at another table with `into()`, `in()` or `from()` (`Invoice.update(...).in('invoice_2024')`);
- `RawQuery` statements, `driver.execute()` with a compiled expression, `driver.executeOnDb()` and raw SQL;
- schema builders;
- rows the database changes by itself: foreign-key `ON DELETE CASCADE` or `SET NULL`, and triggers;
- writes of other services to the same database.

A static write of a subclass without its own `@Model()` (`Sub.update()`, `Sub.destroy()`), and `destroy()` of an instance, run as its decorated parent, so observers see the parent as `model`. The other writes of an instance of such a class throw `OrmException`.

## Related

- [Model hooks](26-model-hooks.md): refuse or change a write.
- [Query middlewares](30-query-middlewares.md): the hooks and their order.
- [Transactions](08-transactions.md): the transaction the capture joins.
- [`@spinajs/orm-history`](../orm-history/README.md): row history built on the capture.
