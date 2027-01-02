# Recover from a failed statement and retry a transaction

PostgreSQL treats a transaction differently from MySQL in two ways. After any failed statement it refuses every further statement until the transaction rolls back. Under `SERIALIZABLE` it may roll a transaction back on its own and expect you to run it again. This recipe places an order under `SERIALIZABLE`, lets an optional step fail without losing the order, and retries the whole transaction on a serialization failure or a deadlock.

## When to use

- One statement inside a transaction may fail as an expected outcome (a duplicate coupon, a row that already exists), and the rest should still commit.
- Concurrent requests read and then write the same rows (limits, balances, seat counts), and you want PostgreSQL to detect the conflict instead of writing locks by hand.
- A transaction fails now and then with SQLSTATE `40001` (`could not serialize access`) or `40P01` (`deadlock detected`).

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-postgres`, `@spinajs/di`
- A connection set up as in [Connect to PostgreSQL](01-connect-to-postgresql.md).
- Tables `orders ("id" identity key, "customer_id", "status", "total")` and `coupon_redemptions` with a unique index on `("coupon", "customer_id")`.
- The general transaction API: [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md).

## Steps

1. Open the transaction with `{ isolation: 'SERIALIZABLE' }`. The driver sends `SET TRANSACTION ISOLATION LEVEL SERIALIZABLE` right after `BEGIN`, before your callback runs.
2. Wrap the step that may fail in a nested `transaction()` and catch its rejection outside the nested callback. The nested call is a `SAVEPOINT`; a failure rolls back to it, and the outer transaction stays usable.
3. Queue side effects with `driver.Transactions.afterCommit()`. They run once, after the attempt that commits, never after a rolled-back attempt.
4. Catch errors around the whole `transaction()` call and run it again when the SQLSTATE is `40001` or `40P01`. Read the SQLSTATE through `inner`: the driver wraps the `pg` error in an ORM error.

```ts sample
import { DI } from '@spinajs/di';
import { IInsertResult, Orm, UniqueViolation } from '@spinajs/orm';
import '@spinajs/orm-postgres';

const MAX_ATTEMPTS = 3;
const MAX_OPEN_ORDERS = 5;

// serialization_failure and deadlock_detected: PostgreSQL rolled the transaction back, and a new attempt may succeed
const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']);

export interface OrderEvents {
  orderPlaced(orderId: number): Promise<void>;
}

function sqlState(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; typeof current === 'object' && current !== null && depth < 5; depth++) {
    const code: unknown = Reflect.get(current, 'code');
    if (typeof code === 'string') {
      return code;
    }
    current = Reflect.get(current, 'inner');
  }
  return undefined;
}

export async function placeOrder(customerId: number, total: number, coupon: string | undefined, events: OrderEvents): Promise<number> {
  const orm = await DI.resolve(Orm);
  const shop = orm.Connections.get('shop')!;

  for (let attempt = 1; ; attempt++) {
    try {
      return await shop.transaction(
        async () => {
          const open = await shop.select().from('orders').where('customer_id', customerId).where('status', 'open').selectCount();
          if (open >= MAX_OPEN_ORDERS) {
            throw new Error(`customer ${customerId} has ${open} open orders`);
          }

          let discount = 0;
          if (coupon !== undefined) {
            try {
              await shop.transaction(async () => {
                await shop.insert().into('coupon_redemptions').values({ coupon, customer_id: customerId });
              });
              discount = 0.1;
            } catch (err) {
              // already redeemed: the savepoint rolled back, the order goes on at full price
              if (!(err instanceof UniqueViolation)) {
                throw err;
              }
            }
          }

          const created = (await shop
            .insert()
            .into('orders')
            .values({ customer_id: customerId, status: 'open', total: total * (1 - discount) })
            .returning(['id'])) as IInsertResult;
          const orderId: number = created.Returning[0].id;

          await shop.Transactions.afterCommit(() => events.orderPlaced(orderId));
          return orderId;
        },
        { isolation: 'SERIALIZABLE' },
      );
    } catch (err) {
      const state = sqlState(err);
      if (attempt >= MAX_ATTEMPTS || state === undefined || !RETRYABLE_SQLSTATES.has(state)) {
        throw err;
      }
    }
  }
}
```

Two requests for the same customer that both count `4` open orders cannot both commit: PostgreSQL fails one of them with `40001`, and its retry counts `5` and refuses.

## How it works

1. `transaction(cb, options)` takes one client from the pool and runs `BEGIN` and `SET TRANSACTION ISOLATION LEVEL ...` on it. Every statement inside `cb` runs on that client.
2. The nested `transaction()` runs `SAVEPOINT "sp_1"`. On success it runs `RELEASE SAVEPOINT "sp_1"`; on a throw it runs `ROLLBACK TO SAVEPOINT "sp_1"`, which clears the failed state, and rethrows.
3. When `cb` resolves, the driver runs `COMMIT`. When `cb` throws or the commit fails, it runs `ROLLBACK`, releases the client and rethrows the original error.
4. A failed statement reaches you as `UniqueViolation`, `ConstraintViolation`, `DataException` or `OrmException`, with the `pg` error as `inner`. A `COMMIT` refused with `40001` reaches you as the `pg` error itself, whose `code` is the SQLSTATE. `sqlState()` reads both.
5. A caught failure whose transaction then tries to commit is refused: PostgreSQL answers the `COMMIT` with a rollback, and `transaction()` rejects with `TransactionAborted`. Its `inner` is the first failure, so `sqlState()` finds that failure's SQLSTATE.

```mermaid
sequenceDiagram
  participant App
  participant D as PostgresOrmDriver
  participant S as PostgreSQL
  App->>D: transaction(cb, SERIALIZABLE)
  D->>S: BEGIN, SET TRANSACTION ISOLATION LEVEL SERIALIZABLE
  App->>D: nested transaction(redeem coupon)
  D->>S: SAVEPOINT "sp_1"
  D->>S: INSERT INTO coupon_redemptions
  S-->>D: 23505 duplicate key
  D->>S: ROLLBACK TO SAVEPOINT "sp_1"
  D-->>App: UniqueViolation (caught, order goes on)
  App->>D: insert order
  D->>S: COMMIT
  S-->>D: 40001 could not serialize access
  D->>S: ROLLBACK
  D-->>App: error with code 40001
  App->>D: transaction(cb, SERIALIZABLE), second attempt
```

Details: [Transactions](../02-transactions.md) on this driver, [Transactions](../../orm/08-transactions.md) in `@spinajs/orm`.

## Variations

- **Lock the rows instead of retrying.** Under the default `READ COMMITTED`, `shop.select().from('accounts').where('id', id).forUpdate()` compiles `... FOR UPDATE` and makes concurrent writers of that row wait. `forShare()` compiles `FOR SHARE`.
- **Keep writers off a whole table.** `await shop.Transactions.lockTableShared('orders')` inside the transaction runs `LOCK TABLE "orders" IN SHARE ROW EXCLUSIVE MODE`; readers go on. `limitLockWait(5)` before it gives up after 5 s with `LockTimeout`.
- **`REPEATABLE READ`.** `{ isolation: 'REPEATABLE READ' }` also fails with `40001` when a row you update was changed by a transaction that committed after yours began. Retry it the same way.
- **Bound every statement and lock wait of a transaction.** Override `_begin()` in a driver subclass and run `SET LOCAL statement_timeout` and `SET LOCAL lock_timeout` there; see [Transaction primitives: custom implementation](../02-transactions.md#transaction-primitives-custom-implementation).

## Pitfalls

- **A `try`/`catch` inside the callback does not heal the transaction.** The next statement fails with `25P02` (`current transaction is aborted`). If the callback catches and returns, `transaction()` rejects with `TransactionAborted` and nothing is written. Wrap the risky statement in a nested `transaction()`.
- **Catch the nested rejection outside the nested callback.** A `catch` inside it leaves the savepoint aborted, and the nested call rejects with `25P02` anyway.
- **A nested transaction must not wait for its outer one.** Savepoints of one transaction share one client and take turns, so nested calls under `Promise.all` are safe but no faster. A savepoint callback that awaits other work of the outer transaction never ends; see [Transactions: important behaviour](../../orm/08-transactions.md#important-behaviour).
- **The whole callback runs again on a retry.** Keep it free of side effects outside the database (emails, HTTP calls, queue messages), or put them in `Transactions.afterCommit()`.
- **`instanceof OrmException` misses a refused `COMMIT`.** A `40001` raised by `COMMIT` is the raw `pg` error. Match the SQLSTATE, as `sqlState()` does.
- **The driver retries nothing inside a transaction**, and `transaction()` itself is not retried. A lost connection rejects the transaction; only your loop runs it again.
- **A transaction holds a pooled client until it ends.** `Pool.Max` bounds how many run at once; further calls wait up to `Pool.AcquireTimeout`. Keep slow work outside the callback.
- **`READ UNCOMMITTED` is `READ COMMITTED` on PostgreSQL.** The driver accepts it, and the server upgrades it.

## See also

- [Transactions](../02-transactions.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Reject a stale edit with optimistic locking](../../orm/recipes/05-reject-a-stale-edit.md)
- [Read inserted rows back and upsert with ON CONFLICT](02-returning-and-on-conflict-upserts.md)
