# Transactions

`MsSqlOrmDriver` implements the transaction primitives of `OrmDriver` with `mssql.Transaction`. `driver.transaction(cb, { isolation })` begins a SQL Server transaction at the requested isolation level, nested calls become `SAVE TRANSACTION` savepoints, and every statement inside the callback runs on the transaction's connection.

## How it works

1. `OrmDriver.transaction(cb, options)` checks `options.isolation` against `SupportedIsolationLevels`; an unlisted level throws `OrmException`. All four levels are listed here.
2. **Outermost call.** `_begin(options)` creates `this._connectionPool.transaction()` and calls `begin()` with the mapped `mssql.ISOLATION_LEVEL`, or with none (the server default, `READ COMMITTED`). It returns an `IMsSqlTransactionContext`: `{ transaction, request: transaction.request(), depth: 0 }`.
3. The driver's `Transactions` service runs `cb` with `ctx` in its `AsyncLocalStorage`. `executeOnDb()` finds the context there and sends each statement through a new `ctx.transaction.request()`; see [Executing statements](02-executing-statements.md). `ctx.request` runs only the savepoint statements. Once the transaction ended, a statement still issued from that async path (a promise the callback did not await) is refused: `mssql` answers "Transaction has not begun" (an error whose `code`, or whose `inner`'s `code`, is `ENOTBEGUN`), and the statement never runs in another request's transaction. A nested `transaction()` started from that path is refused the same way; it does not open a transaction of its own (`ReroutesEndedTransaction` is `false` on this driver). On the other drivers such a statement runs outside any transaction, committed on its own. Await everything inside the callback.
4. **Nested call.** With a transaction already in scope, `driver.Transactions` names a savepoint `sp_<depth>` and calls `_savepoint()`: `SAVE TRANSACTION [sp_1]`. On success `_releaseSavepoint()` runs, which does nothing: T-SQL has no `RELEASE SAVEPOINT`. On error `_rollbackToSavepoint()` runs `ROLLBACK TRANSACTION [sp_1]` and the error is re-thrown.
5. **End.** A resolved callback calls `_commit()` (`transaction.commit()`). A rejected one calls `_rollback()` (`transaction.rollback()`) and re-throws. `_dispose()` does nothing: `mssql` returns the connection to the pool itself. `afterCommit` callbacks run after commit.

| `ITransactionOptions.isolation` | `mssql.ISOLATION_LEVEL` |
| --- | --- |
| `'READ UNCOMMITTED'` | `READ_UNCOMMITTED` |
| `'READ COMMITTED'` | `READ_COMMITTED` |
| `'REPEATABLE READ'` | `REPEATABLE_READ` |
| `'SERIALIZABLE'` | `SERIALIZABLE` |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Transaction primitives | `_begin`, `_commit`, `_rollback`, `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint`, `_dispose` (protected, on the driver) | `mssql.Transaction` with `SAVE TRANSACTION` / `ROLLBACK TRANSACTION` | | Override in a driver subclass. `_begin()` must return an `IMsSqlTransactionContext`, because `executeOnDb()` reads its `transaction` and the savepoint primitives its `request`. |
| Transaction context | `IMsSqlTransactionContext`, exported interface; the value of `driver.Transactions.Current` inside a transaction | `{ transaction: mssql.Transaction, request: mssql.Request, depth, afterCommit? }` | | Read it in an `executeOnDb()` override; `transaction.request()` gives a new request on the transaction's connection. |
| Isolation levels | `SupportedIsolationLevels` (public, read-only array) | all four | | Override the property in a subclass to forbid a level on a connection. |

### Transaction context: custom implementation

Read the context in an `executeOnDb()` override to act on statements that run inside a transaction, for example to tag them for the server's activity monitor:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { QueryContext } from '@spinajs/orm';
import { IMsSqlTransactionContext, MsSqlOrmDriver } from '@spinajs/orm-mssql';

/** Prefixes every statement sent inside a transaction with a comment naming its nesting depth. */
@Injectable('orm-driver-mssql-tx-tagged')
@NewInstance()
export class TaggedTransactionMsSqlDriver extends MsSqlOrmDriver {
  public async executeOnDb(stmt: string, params: any[], context: QueryContext): Promise<any> {
    const tx = this.Transactions.Ambient as IMsSqlTransactionContext | undefined;

    return super.executeOnDb(tx ? `/* tx depth ${tx.depth} */ ${stmt}` : stmt, params, context);
  }
}
```

Register it with `Driver: 'orm-driver-mssql-tx-tagged'` on the connection, or with `DI.register(TaggedTransactionMsSqlDriver).as('orm-driver-mssql')` before `Orm` resolves to use it for every MSSQL connection.

## Important behaviour

- **One statement at a time.** Every statement of a transaction runs on its one connection, and `mssql` refuses a second one while the first still runs: the error has the code `EREQINPROG` on `err.inner`. Await each statement before you start the next; do not use `Promise.all` inside a transaction. Nested `transaction()` calls take turns, so those may start together.
- **A deadlock ends the whole transaction.** SQL Server rolls back the transaction it picks as the victim (error 1205, `err.inner.number`), its savepoints included. Every later statement of it and the commit fail. Run the whole unit of work again, never the one statement.
- **Row locks are table hints.** `forUpdate()` writes `WITH (UPDLOCK, ROWLOCK)` and `forShare()` writes `WITH (REPEATABLEREAD, ROWLOCK)`; both last until the transaction ends. `driver.Transactions.lockTableShared(table)` locks a whole table against writes ([Shared table lock](../orm/08-transactions.md#shared-table-lock)).
- **DDL is transactional.** SQL Server rolls back `CREATE TABLE` and `ALTER TABLE` with the transaction, so `Migration.Transaction.Mode: MigrationTransactionMode.PerMigration` makes a migration atomic.
- **Savepoint names are inlined**, bracket-quoted with `]` doubled, because T-SQL does not accept a savepoint name as a parameter.
- **Releasing a savepoint does nothing.** A savepoint stays reachable until the outer transaction ends.
- **Rollback errors are swallowed.** `OrmDriver` ignores an error from `_rollback()` and re-throws the callback's error.

## Best practices

- Run every statement of a unit of work inside one `driver.transaction()` call; statements outside it run on separate pooled connections.
- To read a row and then change it, lock it with `forUpdate()`. Ask for `SERIALIZABLE` only where a range must stay stable, such as "no other booking overlaps this one".
- Repeat a unit of work after a deadlock from outside `transaction()`, with a limit on the attempts.
- Use `driver.Transactions.afterCommit()` for side effects such as e-mails; they run only after `COMMIT` succeeds.

## Patterns and antipatterns

```ts
// Don't: two statements outside a transaction run on separate pooled connections, and the first stays when the second fails
await driver.update().in('accounts').update({ Balance: 90 }).where('Id', 1);
await driver.update().in('accounts').update({ Balance: 110 }).where('Id', 2);

// Do
await driver.transaction(async () => {
  await driver.update().in('accounts').update({ Balance: 90 }).where('Id', 1);
  await driver.update().in('accounts').update({ Balance: 110 }).where('Id', 2);
});

// Don't: the second statement starts while the first runs, and fails with EREQINPROG
await driver.transaction(() => Promise.all([first(), second()]));
```

## Examples

### Record a payment and mark the invoice paid

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function payInvoice(invoiceId: number, amount: number): Promise<void> {
  const driver = DI.get(Orm)!.Connections.get('billing')!;

  await driver.transaction(async () => {
    // the row stays locked until COMMIT, so two payments of one invoice cannot both see it open
    const [invoice] = await driver.select<{ Status: string }[]>().from('invoices').where('Id', invoiceId).forUpdate();
    if (invoice?.Status !== 'open') {
      throw new Error(`invoice ${invoiceId} is not open`);
    }

    await driver.insert().into('payments').values({ InvoiceId: invoiceId, Amount: amount });
    await driver.update().in('invoices').update({ Status: 'paid' }).where('Id', invoiceId);
  });
}
```

### Keep the order when the optional coupon fails

A nested `transaction()` is a savepoint: its failure rolls back only the coupon.

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function placeOrder(orderId: number, coupon?: string): Promise<void> {
  const driver = DI.get(Orm)!.Connections.get('billing')!;

  await driver.transaction(async () => {
    await driver.update().in('orders').update({ Status: 'placed' }).where('Id', orderId);

    if (coupon) {
      await driver
        .transaction(async () => {
          await driver.update().in('coupons').update({ UsedBy: orderId }).where('Code', coupon).whereNull('UsedBy');
        })
        .catch(() => undefined);
    }
  });
}
```

## Related

- [Transactions](../orm/08-transactions.md): `transaction()`, `Transactions.afterCommit()`, isolation levels, and who opens transactions for you.
- [Executing statements](02-executing-statements.md): how a statement gets a request of the transaction.
- [Migrations](../orm/10-migrations.md): `Migration.Transaction.Mode`.
