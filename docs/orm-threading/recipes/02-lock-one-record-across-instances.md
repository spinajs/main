# Lock one record across all instances

Two "ship" clicks on the same order, handled by two different servers, both read `Status = 'paid'` and both buy a shipping label. A database transaction cannot prevent that, because the carrier call happens outside the database. Take a lock named after the record first: callers for the same order wait their turn on any instance, callers for different orders run in parallel, and the transaction runs inside the lock.

## When to use

- Work on one record includes a side effect a rollback cannot undo: a payment, a carrier label, an email, a file upload.
- Concurrent requests for the same record may land on different instances, or on the same one.
- A caller should wait a few seconds for the record instead of failing at once.

## What you need

- Packages: `@spinajs/orm-threading`, `@spinajs/threading`, `@spinajs/orm` and a driver
- `OrmMutex` registered and the `__mutex__` table created: [Set up database locks for several app instances](01-set-up-database-locks.md)

## Steps

1. Name the lock after the record, within 32 characters: `order-ship-${orderId}`.
2. Give every call its own `Holder`. The default holder is one per process, so two requests on the same instance would both get the lock.
3. Acquire; when another holder has the lock, `mutex_wait()` for the rest of your time budget and acquire again. Another caller can win between the two calls, hence the loop.
4. Inside the lock, re-read the record and check it is still in the state you expect. Do the side effect, then the writes in one transaction.
5. Release in `finally` with `deleteOnClose`, so per-record rows do not pile up in the table.

```ts sample
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Mutex, MutexLockOptions, mutex_acquire, mutex_release, mutex_wait } from '@spinajs/threading';
import { OrmMutex } from '@spinajs/orm-threading';

DI.register(OrmMutex).as(Mutex);

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public Status: string;

  public TrackingNumber: string | null;
}

@Connection('default')
@Model('shipments')
export class Shipment extends ModelBase<Shipment> {
  @Primary()
  public Id: number;

  public order_id: number;

  public TrackingNumber: string;
}

export interface Carrier {
  createLabel(orderId: number): Promise<string>;
}

export class RecordBusy extends Error {}

export async function withRecordLock<T>(name: string, waitMs: number, work: () => Promise<T>): Promise<T> {
  // 32 hex characters, the size of the Holder column
  const options: MutexLockOptions = { Name: name, Holder: randomUUID().replace(/-/g, ''), ttl: 60_000 };
  const deadline = Date.now() + waitMs;

  while (!(await mutex_acquire(options)).Locked) {
    const left = deadline - Date.now();
    if (left <= 0 || !(await mutex_wait(name, left))) {
      throw new RecordBusy(`${name} is still locked after ${waitMs} ms`);
    }
  }

  try {
    return await work();
  } finally {
    await mutex_release(options, true);
  }
}

export async function shipOrder(orderId: number, carrier: Carrier): Promise<Order> {
  return withRecordLock(`order-ship-${orderId}`, 10_000, async () => {
    const order = await Order.getOrFail(orderId);
    if (order.Status !== 'paid') {
      // shipped by a caller that held the lock before us
      return order;
    }

    const tracking = await carrier.createLabel(orderId);

    return Order.transaction(async () => {
      order.Status = 'shipped';
      order.TrackingNumber = tracking;
      await order.update();
      await Shipment.create({ order_id: orderId, TrackingNumber: tracking });
      return order;
    });
  });
}
```

## How it works

1. `mutex_acquire()` runs one conditional `UPDATE` on the `order-ship-<id>` row, inserting the row first when it is missing. With a fresh `Holder` per call, only one caller in the whole cluster changes the row; every other call, on this instance or another, gets `Locked: false` at once.
2. `mutex_wait()` polls the row every `threading.mutex.checkInterval` ms (default `500`, first check after one interval). It resolves `true` when the row is unlocked, expired or gone, and `false` once `left` ms have passed. It does not take the lock, so the loop acquires again.
3. `Order.transaction()` opens its transaction after the lock is taken. The lock row is written outside it, so other instances see the lock at once, and a rollback of the order writes does not undo it.
4. `mutex_release(options, true)` deletes the row only where `Holder` is this call's holder. If the lease ran out and another caller took over, the row has another holder and nothing is deleted.
5. The second caller, once it gets the lock, re-reads the order, finds `shipped` and returns without a second label.

Details: [Database mutex](../01-database-mutex.md#acquireoptions), [Transactions](../../orm/08-transactions.md).

```mermaid
sequenceDiagram
  participant A as Request on instance A
  participant B as Request on instance B
  participant DB as __mutex__ table
  A->>DB: acquire order-ship-42, holder a
  DB-->>A: Locked true
  B->>DB: acquire order-ship-42, holder b
  DB-->>B: Locked false
  B->>DB: wait, poll every checkInterval
  A->>A: carrier label, then transaction
  A->>DB: release and delete row of holder a
  DB-->>B: row gone, wait resolves true
  B->>DB: acquire again
  DB-->>B: Locked true
  B->>B: order is shipped, return it
```

## Variations

- **Fail fast instead of waiting.** Pass `waitMs = 0`: the first refused acquire throws `RecordBusy`, which an HTTP layer can map to `409 Conflict`.
- **Keep the rows.** `mutex_release(options)` without `true` only unlocks; the row keeps `Holder` and `Updated_at`, which shows the last caller in [a lock list](03-inspect-and-free-locks.md).
- **Long work.** Renew the lease while the work runs and stop when `renew` returns `false`; see the heartbeat in [Run a job on one instance only](../../threading/recipes/01-run-a-job-on-one-instance.md).
- **Only database writes.** When the work is nothing but writes to the record, optimistic locking needs no lock table: [Reject a stale edit with optimistic locking](../../orm/recipes/05-reject-a-stale-edit.md).

## Pitfalls

- **Taking the lock inside a transaction.** `__mutex__` lives on the `default` connection, and a query inside `transaction()` on that connection joins it. The lock write then commits only with your transaction, and a rollback undoes it. Take the lock first, open the transaction inside it, as above.
- **Locking several records at once.** Acquire the locks one after another, always in the same order (sorted ids), so two callers never each hold a lock the other is waiting for. Inside the transaction, write the records one after another too, not under `Promise.all`; see [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md#pitfalls).
- **A lease shorter than the work.** After `ttl` (60 s here) another caller may take the lock while the first still runs. Pick a `ttl` well above the slowest run, or renew.
- **Reusing one holder.** A holder from config or a constant on every call makes all calls one owner; they all get the lock.
- **Trusting the state read before the lock.** Read the record again inside the lock; a value read before it may already be stale.

## See also

- [Set up database locks for several app instances](01-set-up-database-locks.md)
- [Database mutex](../01-database-mutex.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Serialize work inside one process](../../threading/recipes/02-serialize-work-in-one-process.md)
