# Transactions

`OrmDriver.transaction(cb, options?)` runs a callback inside a database transaction: it commits when the callback resolves and rolls back when it throws. The transactions of a connection live on its `Transactions` service, `driver.Transactions`; `transaction()` forwards to `driver.Transactions.run()`. Every query, model write and `save()` issued inside the callback joins the transaction automatically, and a nested call becomes a savepoint.

## How it works

1. You call `driver.transaction(cb, options?)`, or `Model.transaction(cb, options?)`, which forwards to the driver of the model's connection.
2. `driver.Transactions.run()` checks `options.isolation` against `OrmDriver.SupportedIsolationLevels`. An unlisted level throws `OrmException` (`isolation level <level> not supported by driver <driver>`) before anything reaches the database.
3. It reads the ambient context from the service's `AsyncLocalStorage` (`driver.Transactions.Current`).
4. **No transaction in scope:** on a driver whose `supportedFeatures().concurrentTransactions` is `false` (SQLite, PGlite), the call first waits for the outermost transactions queued before it on this driver. The [session settings](34-session-settings.md) of the current async path are read. Then the driver's `_begin(options)` opens one and returns an `ITransactionContext` with `depth = 0`. The settings, if any, are the first statement after it. The callback runs inside `AsyncLocalStorage.run(ctx, ...)` and receives the driver.
5. Every statement executed inside the callback reads the context and runs on the transaction's connection. Nothing is passed by hand.
6. The callback settles; the driver waits until every savepoint and statement already waiting for its turn in this transaction ran. The callback resolves: `_commit(ctx)`. The callback or the commit throws: `_rollback(ctx)`, and the original error is rethrown. A failing rollback is swallowed so it cannot hide that error.
7. `_dispose(ctx)` releases the connection, exactly once, on every path.
8. Callbacks queued with `driver.Transactions.afterCommit()` run in registration order, outside the transaction. Then `transaction()` resolves with the callback's return value.
9. **A transaction already in scope:** the call waits for its turn on the same level (the enclosing transaction or savepoint): until no other savepoint is open there, in call order, and the statements already running there settled. It then takes a savepoint named `sp_<n>` with `_savepoint()`, runs the callback, waits for everything the callback started on the new level (its statements and its own nested calls), then `_releaseSavepoint()` on success or `_rollbackToSavepoint()` on a throw, and rethrows. From the step that sends that end statement, a statement of the savepoint's own async path belongs to the enclosing level: it waits there and runs after the savepoint ended. The enclosing transaction stays open. While the savepoint is open, a statement of the enclosing level waits for it to end.

```mermaid
sequenceDiagram
  participant App
  participant Driver as OrmDriver
  participant Tx as Transactions
  participant ALS as AsyncLocalStorage
  participant DB as Database
  App->>Driver: transaction(cb, { isolation })
  Driver->>Tx: run(cb, { isolation })
  Tx->>Tx: validate isolation
  Tx->>DB: _begin(options)
  Tx->>ALS: run(ctx, cb)
  ALS->>App: cb(driver)
  App->>Driver: queries, save(), nested transaction()
  Driver->>ALS: Transactions.Current
  Driver->>DB: statements on ctx connection
  Tx->>DB: savepoints
  App-->>Tx: cb resolves
  Tx->>DB: _commit(ctx)
  Tx->>DB: _dispose(ctx)
  Tx->>App: afterCommit callbacks
  Tx-->>App: callback result
```

### Who opens a transaction for you

| Caller | When |
| --- | --- |
| `ModelBase.save()` | Always; the whole graph is one transaction. See [Unit of work](07-unit-of-work.md). |
| `SingleRelation.set()`, `SingleRelation.remove()` | Always; attach or delete plus the owner update. |
| `OneToManyRelationList.sync()` / `update()`, `ManyToManyRelationList.sync()` / `update()` | Always; see [Relations](06-relations.md). |
| A query builder | When a `QueryMiddleware.transactional(query)` returns `true` and no transaction is in scope. See [Query middlewares](30-query-middlewares.md). |
| A multi-row insert split into several statements | Always; see [Insert, update and delete](29-insert-update-and-delete.md#important-behaviour). |
| The migration service | Per `MigrationTransactionMode`; see [Migrations](10-migrations.md). |

Each of these becomes a savepoint when you call it inside your own `transaction()`. A transactional query middleware joins your transaction as it is, with no savepoint.

### Shared table lock

`driver.Transactions.lockTableShared(table)` keeps other writers off `table` until the transaction in scope ends. Readers go on. Use it between a check and a change that relies on the check, such as a migration that verifies rows before it drops a column.

| Driver | Statement |
| --- | --- |
| PostgreSQL | `LOCK TABLE <table> IN SHARE ROW EXCLUSIVE MODE`: one transaction holds it at a time |
| MySQL | `SELECT COUNT(*) FROM <table> FOR UPDATE`. `LOCK TABLES` would commit the open transaction, so it is a locking read of every row. Exclusive, because InnoDB may count through a secondary index and put shared locks on that index only, where an update of an unindexed column never looks. Plain reads go on; other locking reads (`FOR SHARE`, `FOR UPDATE`) wait too. The next-key locks keep inserts out only under `REPEATABLE READ` (the InnoDB default), and DDL ends the transaction and the lock with it. |
| MSSQL | `SELECT COUNT(*) FROM <table> WITH (TABLOCK, HOLDLOCK)` |
| SQLite | `DELETE FROM <table> WHERE 0`, which takes the database's `RESERVED` lock: every other writer waits, on any table |

Outside a transaction it throws `InvalidOperation` (`lockTableShared must run inside a transaction`). A driver whose `Transactions` service does not implement it throws `NotSupported`.

The call waits for the transactions that are writing the table. `limitLockWait(seconds)` before it bounds that wait on PostgreSQL, for every lock waited for from then on until the outermost transaction ends; the error is `LockTimeout`. `seconds` must be above 0; 0 means no limit on PostgreSQL.

```ts sample
import { LockTimeout, OrmDriver } from '@spinajs/orm';

export async function withTheTable(driver: OrmDriver, table: string, work: () => Promise<void>): Promise<boolean> {
  try {
    await driver.transaction(async () => {
      await driver.Transactions.limitLockWait(5);
      await driver.Transactions.lockTableShared(table);
      await work();
    });
    return true;
  } catch (err) {
    if (err instanceof LockTimeout) return false;
    throw err;
  }
}
```

MySQL and SQL Server set their limit per session, not per transaction, so `limitLockWait()` changes nothing there: MySQL waits `innodb_lock_wait_timeout` (50 s by default) and then throws `LockTimeout` too. SQLite waits its busy timeout and throws `OrmException`.

## Configuration

`transaction()` takes an `ITransactionOptions` object. One configuration-file key applies to every connection; migration transactions are configured in [Migrations](10-migrations.md).

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `ITransactionOptions.isolation` | `IsolationLevel` | unset (database default) | `'READ UNCOMMITTED'`, `'READ COMMITTED'`, `'REPEATABLE READ'`, `'SERIALIZABLE'`, limited to the driver's `SupportedIsolationLevels` | Isolation level of the outermost transaction. A nested call only validates it; the savepoint inherits the enclosing level. |
| `db.Transaction.TurnWarnMs` | `number` | `30000` | Integer from `0` (off) to `2147483647` | Milliseconds after which work that still waits for its turn in a transaction logs one warning. |

```ts
await driver.transaction(async () => reserveStock(orderId), { isolation: 'SERIALIZABLE' });
```

`OrmDriver.SupportedIsolationLevels` is empty on the base class, so a driver that declares nothing rejects every explicit level. Check each driver's page for its list: [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/02-transactions.md).

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `OrmDriver.transaction(cb, options?)` | Runs `cb` in a transaction of this connection | Forwards to `Transactions.run()` | Not overridden. |
| `Transactions` (`driver.Transactions`) | Owns the transactions of one connection: begin, commit or rollback, dispose, savepoints and their turns, `afterCommit`, written tables, session settings | One instance per driver, created on first use from the driver's container | Subclass and register it `.as(Transactions)` in the driver's `resolve()`. Shipped: `PostgresTransactions` (PGlite inherits it), `MySqlTransactions`, `MsSqlTransactions`, `SqliteTransactions` |
| `Transactions.afterCommit(cb)` | Queues `cb` until the outermost commit; runs it at once outside a transaction | `Transactions` | Not overridden. |
| `Transactions.Current` | The `ITransactionContext` in scope on this async path; `undefined` outside a transaction, once that transaction ended, and while its `COMMIT` or `ROLLBACK` is in flight (except on SQL Server, see below) | Reads the service's `AsyncLocalStorage` | Not overridden. |
| `Transactions.InScope` | The transaction a statement issued now runs in or waits for: `Current`, and also while its `COMMIT` or `ROLLBACK` is in flight. On SQL Server also once the transaction ended. The result cache, replica routing and native streaming read it | Reads the service's `AsyncLocalStorage` | Not overridden. |
| `Transactions.Ambient` | The context this async path carries, also after its transaction ended. An engine's statement path picks the connection by it | Reads the service's `AsyncLocalStorage` | Not overridden. |
| `Transactions.outsideTransaction(fn)` | Runs `fn` with no transaction in scope, so its statements use a connection of their own and are not rolled back with the transaction | `Transactions` | Not overridden. |
| `Transactions.sessionSettings()` | The merged [session settings](34-session-settings.md) of the current async path; `undefined` when none apply | `Transactions` | Register a `ConnectionSessionSettings` provider. |
| `Transactions.withSessionSettings(run)` | Runs one statement: it waits for its turn inside a transaction, and opens a transaction outside one when session settings apply. Every driver sends its statements through it | `Transactions` | Not overridden; call it in a driver's statement path. |
| `Transactions.writtenTables()` | Names of the tables this transaction wrote, in lower case; `'all'` once a write named no table; `undefined` outside a transaction. A table stays listed after the savepoint that wrote it rolled back | `Transactions` | Not overridden. |
| `Transactions.recordWrite(tables)` | Adds table names, or `'all'`, to that list. Builders call it; call it after raw SQL that writes | `Transactions` | Not overridden. |
| `Transactions.assertInTransaction(operation)` | Throws `InvalidOperation` (`<operation> must run inside a transaction`) when no transaction is in scope | `Transactions` | Not overridden. |
| `Transactions.releaseStorage()` | Switches the transaction context off for a closed connection. `Orm.dispose()` calls it; a later transaction turns it on again | `Transactions` | Not overridden. |
| `OrmDriver.ReroutesEndedTransaction` (protected) | Whether work from an ended transaction's async path takes a transaction of its own (`true`) or stays on the ended one, so the driver's client refuses it (`false`, `orm-mssql`); read by `Transactions` | `true` | Set `false` in a driver subclass whose client refuses a request on a finished transaction. |
| `Transactions.lockTableShared(table)` | Keeps other writers off `table` until the transaction ends | Base throws `NotSupported`; each shipped engine's subclass implements it | Override in a `Transactions` subclass; call `this.assertInTransaction('lockTableShared')` first. |
| `Transactions.limitLockWait(seconds)` | A statement that waits longer for one lock throws `LockTimeout`, until the outermost transaction ends | Base checks the transaction and changes nothing; `PostgresTransactions` sends `SET LOCAL lock_timeout` | Override in a `Transactions` subclass, for an engine that can limit the wait of one transaction only |
| `Transactions.schemaChange(run)` | Runs `run` in a transaction a schema change may rebuild a table in | A plain transaction; `SqliteTransactions` turns enforced foreign keys off around it | Override in a `Transactions` subclass. See [Schema builder](09-schema-builder.md). |
| `ModelBase.transaction(cb, options?)` | Runs `cb` in a transaction on the model's connection | Static model mixin forwarding to the descriptor's driver | Not overridden. |
| Transaction primitives `_begin`, `_commit`, `_rollback`, `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint`, `_dispose` | Dialect SQL for each step; `_begin` acquires a pooled connection and stores it on `ITransactionContext.connection` | Each dialect driver; `OrmDriver` hands them to `Transactions` as `ITransactionHooks`, the second constructor argument | Implement them as protected members of a driver subclass and declare `SupportedIsolationLevels`. See [Architecture](12-architecture.md) and [`@spinajs/orm-sql`](../orm-sql/README.md). |

### Types

| Type | Shape |
| --- | --- |
| `TransactionCallback<R>` | `(driver: OrmDriver) => Promise<R>`; its result becomes the result of `transaction()`. |
| `IsolationLevel` | `'READ UNCOMMITTED' \| 'READ COMMITTED' \| 'REPEATABLE READ' \| 'SERIALIZABLE'`. |
| `ITransactionOptions` | `{ isolation?: IsolationLevel }`. |
| `ITransactionContext` | `connection?` (driver handle, absent for a single shared handle such as SQLite), `depth` (savepoints taken so far), `IdentityMap?` (shared by every `save()` in the transaction), `afterCommit?` (queued callbacks, owned by `Transactions`), `WrittenTables?` (what `writtenTables()` reads), `level?` (the outermost `ITransactionLevel`, owned by `Transactions`), `ending?` (its `COMMIT` or `ROLLBACK` was sent), `ended?` (it ended; the context no longer names a transaction) and `end?` (settles once `ended` is set; late work waits for it), all set by `Transactions`. |
| `ITransactionLevel` | One level of a transaction, the outermost one or a savepoint: `parent?` (the level the savepoint was taken from), `held` (a savepoint taken from it is open), `waiting` (statements and savepoints waiting for that savepoint to end, in arrival order), `running` (its statements in flight), `queued` (`afterCommit` callbacks queued inside the savepoint), `ended?` (set as the savepoint's end statement is sent), `transaction` (the context it belongs to), `watch?` (the timer behind `TurnWarnMs`). Owned by `Transactions`. |
| `MigrationTransactionMode` | `None`, `PerMigration`, `PerRun`. See [Migrations](10-migrations.md). |

## Important behaviour

- **The context is per driver.** Each `OrmDriver` instance has its own `Transactions` service, and with it its own `AsyncLocalStorage`. A query on another connection inside the callback does not join the transaction and is not rolled back with it.
- **The callback's promise is the boundary.** Commit runs once the callback resolves. Savepoints and statements already waiting for their turn when the callback settles run before the commit or rollback, and end with it. A statement that reaches the driver only after the commit started (one issued after an `await` the callback did not wait for) runs after commit and dispose. A continuation that outlives its transaction callback keeps that transaction's context; once the transaction ended, a statement there runs outside any transaction (see below), so it never commits with the transaction it was meant for: await everything inside the callback.
- **A statement started inside a transaction but run after it ended runs outside it.** A promise the callback did not await keeps the transaction's async context. Once the outermost transaction committed or rolled back, `driver.Transactions.Current` is `undefined` there. On PostgreSQL a statement then runs as any statement outside a transaction: on a pooled connection of its own, with its own session settings, committed on its own; a nested `transaction()` then runs as a transaction of its own, and one still open when the transaction ended sends no `RELEASE` or `ROLLBACK TO` after it. On SQL Server it is refused (`mssql` answers "Transaction has not begun", `ENOTBEGUN`). On SQLite it waits at the writer gate like a statement from another async path. Work that reaches the driver while the transaction's `COMMIT` or `ROLLBACK` is in flight waits until the transaction ended and is then treated the same way, so what its continuation queues with `afterCommit` runs at once, also when the transaction rolled back: a write committed on its own is never left without its callback. An `afterCommit` callback queued in that window before any such statement belongs to the transaction: it runs after the commit and is dropped by the rollback. `Transactions.Current` is already `undefined` in that window, so code that joins the transaction in scope or opens its own (a `transactional` query middleware or row hook, a split insert, the unit of work, the write capture's locked reads) opens a transaction of its own once the end settled instead of running statement by statement, each committed alone; `TransactionRequired` and `Transactions.assertInTransaction()` refuse. A select in that window is still routed as one inside the transaction (`Transactions.InScope`): it skips the result cache, replicas and native cursors and runs on the primary after the end, so it sees the transaction's writes. SQL Server keeps answering in that window, so its refusal stands. Await everything the transaction must contain.
- **A builder joins when it executes, not when it is built.** Builders run when awaited; one created before `transaction()` and awaited inside the callback runs in the transaction.
- **Nesting is savepoints, never a second transaction.** A failing nested call rolls back only its own work; catch its error to keep the outer transaction alive. An uncaught error unwinds every level.
- **Drivers without concurrent transactions queue outermost calls.** When `supportedFeatures().concurrentTransactions` is `false` (SQLite, PGlite), an outermost `transaction()` waits until the previous one on the same driver has committed or rolled back; calls run in call order. Nested calls are savepoints and never wait for this queue. The queue moves on before `afterCommit` callbacks run, so a callback may open a transaction of its own. A transaction callback that waits for work started on another async path of the same driver, where that work needs its own outermost transaction, never resolves.
- **Savepoints of one transaction take turns.** Nested `transaction()` and `save()` calls started together inside one transaction (`Promise.all`) run one after another, in call order, and a statement of the transaction issued while a savepoint is open waits until that savepoint is released or rolled back. A rollback therefore undoes only its own savepoint's statements and drops only the `afterCommit` callbacks queued inside it. The turn is per level: a savepoint inside a savepoint waits only for its siblings. No level ends while its queue holds work: a savepoint is released only after the nested calls it started, and the transaction commits or rolls back only after the savepoints and statements waiting in it ran; when one of several parallel saves fails, the others still run and are rolled back with the transaction. There is no way to leave the queue: a call whose caller stopped waiting for it (a timeout race) still runs in its turn and commits or rolls back with the transaction.
- **Work that waits for its own savepoint never resolves.** A savepoint callback must not await work of the enclosing transaction that sends a statement after the savepoint began, including work started before it whose first statement comes after an `await` (a query builder's hooks, an async helper): that statement waits for the savepoint to end. A transaction callback must not return while a nested call it started waits for something that happens only after `transaction()` returned: the commit waits for that call. A statement callback (the function a driver passes to `Transactions.withSessionSettings()`) must not open a savepoint: the savepoint waits for the running statement. No error is raised, but for the first two shapes, once work has waited `db.Transaction.TurnWarnMs` (default 30 000 ms) for a held turn, the driver logs one warning naming the connection, the level's depth, how long the work waited (`heldMs`) and how many statements wait; on SQLite the hang also holds every other transaction of the process. For the third shape nothing is logged: the call never settles, and a request that never returns while its transaction stays open is the sign. Look in that request's transaction for the shapes above and for a promise shared while still in flight (the next rule).
- **Share a result between callers only once it has settled.** Work that a savepoint awaits while it holds its turn must not wait for a statement another caller issued on the enclosing level: that statement runs only after the savepoint ends. A cache, a request memo or a once-per-transaction guard that hands a later caller the promise of a read or write still in flight does exactly that when the later caller is inside a savepoint. Keep the settled result instead, and let a caller that finds the work still running do it itself (two overlapping first calls then read twice); see the example under Patterns and antipatterns.
- **A service whose `resolve()` (or a model whose `init`) reads the database is shared while it builds: resolve it before opening a transaction.** Two first resolves inside one transaction, one of them in a nested `transaction()`, wait for each other.
- **An in-process mutex or promise chain (one caller after another) must not be entered from both levels of one transaction:** the later caller holds its savepoint's turn while it waits.
- **`afterCommit` callbacks never run for rolled-back work.** A rollback of the outermost transaction, or a failed commit, drops every queued callback. A rolled-back savepoint drops the callbacks queued inside it; those queued beside it stay. A released savepoint keeps them for the outermost commit. A callback that work the savepoint did not await queues after the savepoint ended belongs to the enclosing level and runs if that level commits, even when the work it reports was rolled back: await the work whose callback you queue.
- **`TransactionAborted` (an `OrmException`): the transaction cannot commit** (a MySQL deadlock; on PostgreSQL a transaction aborted by an earlier error, a failed `ROLLBACK TO SAVEPOINT` of a nested `transaction()`, or a statement that got no answer from the server); its commit is refused and nothing of it is written. Retry the whole `transaction()`; `inner` is what ended it.
- **`afterCommit` errors are logged, not thrown.** A failing callback is logged on the driver's log and the next one still runs. `transaction()` still resolves with the callback's value.
- **`afterCommit` callbacks run outside the transaction.** `Transactions.Current` is `undefined` inside them, and the connection is already released.
- **The identity map lives as long as the transaction.** Every `save()` inside one transaction shares `ITransactionContext.IdentityMap`; it is discarded with the context. See [Unit of work](07-unit-of-work.md#important-behaviour).
- **In-memory models are not rolled back.** A rollback restores the database, not model fields or snapshots set by statements that ran inside it.
- **`ModelBase.transaction` needs a booted model.** `Orm` installs the static mixin on registered models; on a class it never registered, the call throws an `OrmException` naming the model.
- **Isolation on a nested call is ignored.** It is still validated against `SupportedIsolationLevels`, so an unsupported level throws even when nested.

## Best practices

- Prefer `Model.transaction()` in application code; it picks the model's connection for you. Use `model.driver()` when you already hold an instance.
- Use `driver.Transactions.afterCommit()` for side effects that must not happen on rollback: emails, queue messages, cache invalidation.
- Wrap an optional step in a nested `transaction()` and catch its error, so the step can fail without losing the outer work.
- Request `isolation` only for the outermost call, and only a level the driver lists in `SupportedIsolationLevels`.
- Call `driver.Transactions.assertInTransaction('<operation>')` first in a service that must run inside a caller's transaction.
- Keep everything that must be atomic on one connection; a second connection needs its own `transaction()`.

## Patterns and antipatterns

```ts
// Don't: the email goes out even if the commit fails or a later statement throws.
await Invoice.transaction(async () => {
  invoice.Status = 'paid';
  await invoice.update();
  await mailer.sendReceipt(invoice.Id);
});

// Do
await Invoice.transaction(async (driver) => {
  invoice.Status = 'paid';
  await invoice.update();
  await driver.Transactions.afterCommit(() => mailer.sendReceipt(invoice.Id));
});
```

```ts
// Works: the saves take turns, each in its own savepoint, so one failure undoes only its own rows.
await Order.transaction(async () => {
  await Promise.allSettled(orders.map((o) => o.save()));
});

// Don't: perms' query reaches the driver after the savepoint began, so it waits for the savepoint, which waits for perms.
// Do: const perms = await loadPermissions(user); before the nested call.
await Order.transaction(async () => {
  const perms = loadPermissions(user);           // an async helper: its query runs after an await
  await Order.transaction(async () => {
    if ((await perms).canWrite) await order.save();
  });
});
```

```ts
// Don't: the nested call awaits the read the outer call started, which is queued behind the nested call's savepoint.
const reads = new Map<string, Promise<Setting[]>>();
const settingsOf = (name: string): Promise<Setting[]> => {
  let read = reads.get(name);
  if (read === undefined) reads.set(name, (read = (async () => Setting.where('Name', name))()));
  return read;
};
await Setting.transaction(() => Promise.all([settingsOf('mail'), Setting.transaction(() => settingsOf('mail'))]));

// Do: keep what was read; a call that finds the read still running reads for itself.
const known = new Map<string, Setting[]>();
const settledSettingsOf = async (name: string): Promise<Setting[]> => {
  const settled = known.get(name);
  if (settled !== undefined) return settled;
  const rows = await Setting.where('Name', name);
  known.set(name, rows);
  return rows;
};
```

```ts
// Don't: fire-and-forget inside the callback; it may run after commit.
await Order.transaction(async () => {
  void auditLog.insert();
  await order.save();
});

// Do
await Order.transaction(async () => {
  await auditLog.insert();
  await order.save();
});
```

## Examples

### Transfer a balance between two accounts

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('accounts')
export class Account extends ModelBase<Account> {
  @Primary()
  public Id: number;

  public Balance: number;
}

export async function transfer(fromId: number, toId: number, amount: number): Promise<void> {
  await Account.transaction(
    async () => {
      const from = await Account.getOrFail(fromId);
      const to = await Account.getOrFail(toId);

      if (from.Balance < amount) {
        // Rolls back: nothing has been written yet, and nothing will be.
        throw new Error(`account ${fromId} has insufficient funds`);
      }

      from.Balance -= amount;
      to.Balance += amount;

      await from.update();
      await to.update();
    },
    { isolation: 'SERIALIZABLE' },
  );
}
```

### Pay an invoice, award optional loyalty points, notify after commit

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Status: string;

  public customer_id: number;
}

@Connection('default')
@Model('loyalty_points')
export class LoyaltyPoints extends ModelBase<LoyaltyPoints> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Points: number;
}

export interface IAccountingNotifier {
  invoicePaid(invoiceId: number): Promise<void>;
}

export async function payInvoice(invoiceId: number, notifier: IAccountingNotifier): Promise<void> {
  await Invoice.transaction(async (driver) => {
    const invoice = await Invoice.getOrFail(invoiceId);
    invoice.Status = 'paid';
    await invoice.save();

    try {
      // Savepoint: a failure here undoes only the points, not the payment.
      await driver.transaction(async () => {
        await new LoyaltyPoints({ customer_id: invoice.customer_id, Points: 10 }).save();
      });
    } catch {
      // Loyalty points are optional.
    }

    // Runs once the payment is committed; dropped if the transaction rolls back.
    await driver.Transactions.afterCommit(() => notifier.invoicePaid(invoice.Id));
  });
}
```

## Related

- [Unit of work](07-unit-of-work.md): `save()` opens a transaction, shares the identity map through `ITransactionContext`, and nests as a savepoint.
- [Query middlewares](30-query-middlewares.md): `QueryMiddleware.transactional` wraps a single statement and its hooks in a transaction.
- [Relations](06-relations.md): relation writes that run in their own transaction.
- [Migrations](10-migrations.md): `MigrationTransactionMode` and per-migration opt-out.
- [Architecture](12-architecture.md): how a driver implements the transaction primitives.
- [Observability and resilience](13-observability-and-resilience.md): reconnect and retry behaviour around transactions.
- [Session settings](34-session-settings.md): values sent to the database at the start of every transaction.
- [Query result cache](27-query-result-cache.md): how the tables a transaction wrote empty the cache.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/02-transactions.md), [`@spinajs/orm-pglite`](../orm-pglite/README.md): supported isolation levels and dialect notes such as non-transactional DDL.
