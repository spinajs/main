# Send a message only when your transaction commits

An order is saved and an `OrderPlaced` event is emitted. If the transaction rolls back after the emit, the world hears about an order that does not exist; if the process dies after the commit but before the emit, the order is never announced. Turn on the transactional outbox: `emit()` inside a transaction writes the message to a `queue_outbox` table in that transaction, and a relay publishes it after the commit.

## When to use

- A message announces a database change: an order placed, a payment captured, a user deleted.
- Losing the message, or sending one for a rolled-back change, causes real damage: a missing invoice, a double shipment.
- The broker may be down for a while, and emits must not fail the business transaction because of it.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/orm` with a SQLite, PostgreSQL, MySQL or SQL Server driver ([Supported databases](../10-outbox.md#supported-databases)).
- `db.DefaultConnection` set: outbox times are read from that database's clock.
- The queue migrations applied; with the outbox on, the `queue_outbox` table is created on every connection in `queue.outbox.connections`.

## Steps

1. Turn the outbox on and list the ORM connections whose transactions carry messages.
2. Emit inside the transaction, as you would anywhere else. Use `Model.transaction()` or `driver.transaction()`; nothing else changes in the emitting code.
3. Let the relay run. Every process that resolves `QueueService` runs one by default; it publishes right after each commit and every `tick` ms.
4. Make consumers tolerate duplicates: the relay publishes at least once.

```ts title="config/queue.ts"
export default {
  db: { DefaultConnection: 'orders' },
  queue: {
    outbox: {
      enabled: true,
      connections: ['orders'],
      maxAge: '24h',
    },
  },
};
```

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Event, Job, QueueEvent, QueueJob } from '@spinajs/queue';

@Connection('orders')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public TotalCents: number;

  public Status: string;
}

@Event()
export class OrderPlaced extends QueueEvent {
  public OrderId: number;
  public CustomerId: number;
}

@Job()
export class ReserveStock extends QueueJob {
  public OrderId: number;

  public async execute() {
    return { reserved: this.OrderId };
  }
}

export async function placeOrder(customerId: number, totalCents: number) {
  return Order.transaction(async () => {
    const order = await Order.create({ CustomerId: customerId, TotalCents: totalCents, Status: 'placed' });

    // both rows commit or roll back with the order
    await OrderPlaced.emit({ OrderId: order.Id, CustomerId: customerId });
    const reservationJobId = await ReserveStock.emit({ OrderId: order.Id, RetryCount: 3 });

    if (totalCents <= 0) {
      // rolls back the order and both outbox rows: nothing is ever published
      throw new Error('An order must cost something');
    }

    return { order, reservationJobId };
  });
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Db as orders database
  participant Relay as OutboxRelay
  participant Broker
  App->>Db: begin, insert order
  App->>Db: emit() inserts queue_outbox row
  App->>Db: commit
  Db-->>Relay: afterCommit nudge
  Relay->>Db: claim due rows
  Relay->>Broker: publish
  Relay->>Db: mark published
```

- `emit()` looks for an open transaction on the outbox connections. Exactly one: the row is written in it, and `emit()` returns (a job's `JobId` included) without publishing. None: the message is published directly, as without the outbox (mode `'when-in-transaction'`).
- After the outermost commit, the relay of the same process runs a pass at once. Relays in other processes find the row on their next `tick`.
- A failed publish stays `pending` and is retried with backoff (1 s doubling up to 5 min by default). A row whose publish still fails once it is `maxAge` old becomes `dead` and waits for an operator.
- Several relays are safe: each row is claimed by one of them, and every write after the claim is fenced.

Full rules, the error table and the operator queries: [Transactional outbox](../10-outbox.md).

## Variations

- **Emit-only replicas.** Set `queue.outbox.relay: false` on processes that should not publish; the workers that keep `relay: true` publish for them.
- **Always through the table.** `mode: 'always'` writes a row even outside a transaction, in autocommit on the first outbox connection, so a broker outage never fails an `emit()`.
- **Without the outbox.** For a side effect that may be lost but must not be sent for a rolled-back change, emit from `driver.Transactions.afterCommit(() => ...)`; see [Transactions](../../orm/08-transactions.md).
- **Re-drive a dead row.** Set it back to `pending` with a new `CreatedAt`; see [Failures, dead rows and retention](../10-outbox.md#failures-dead-rows-and-retention).

## Pitfalls

- **A transaction on a connection the outbox does not list** makes `emit()` throw `OutboxConnectionNotCovered`, because the message could not roll back with it. Add the connection to `queue.outbox.connections`.
- **Transactions open on two outbox connections** make `emit()` throw `OutboxAmbiguousTransaction`. Emit inside one of them.
- **Consumers see duplicates.** A crash between publish and mark publishes again. Jobs are skipped by `JobId` once finished; events need `queue.deduplicateEvents` or an idempotent handler; see [Handle each event once](06-handle-each-event-once.md).
- **No ordering.** Retries, released rows and several relays reorder messages.
- **A misspelt key under `queue.outbox` is dropped silently** by the configuration validator. Check the spelling when a setting seems ignored.
- **A long outage can kill rows.** If the relay restarts before the broker after an outage longer than `maxAge`, the next failed publish of each old row marks it `dead`. Set `maxAge` above the longest outage you plan for.

## See also

- [Transactional outbox](../10-outbox.md)
- [Transactions](../../orm/08-transactions.md)
- [Handle each event once](06-handle-each-event-once.md)
- [Run a background job and track its progress](01-run-a-background-job.md)
