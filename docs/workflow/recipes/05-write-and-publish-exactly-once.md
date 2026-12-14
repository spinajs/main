# Write to the database and publish an event exactly once

A workflow issues an invoice: it inserts the invoice row and then announces `InvoiceIssued` on the queue. A plain step runs at least once, so a crash at the wrong moment inserts a second invoice or publishes a second event under a new id. Make the write a `transactional` step and publish with `ctx.emit`: the row, the outbox message and the journal row each commit together, so a replay neither repeats them nor loses them.

## When to use

- A step writes to the database the workflow tables live on, and a duplicate row would be a bug.
- A step announces a change on the queue, and consumers must be able to drop redeliveries.
- You want both without writing idempotency checks by hand.

## What you need

- Packages: `@spinajs/workflow`, `@spinajs/queue`, an ORM driver supported by the outbox (SQLite, PostgreSQL or MySQL)
- The queue migrations applied; the outbox creates `queue_outbox` on every connection in `queue.outbox.connections` ([Outbox](../../queue/10-outbox.md))
- The models you write in the step on the workflow connection

## Steps

1. Turn the outbox on for the workflow connection. `workflow.outbox: 'required'` makes the engine refuse to boot when it is not.

```ts sample
const config = {
  db: { Aliases: { workflow: 'default' } },
  queue: { outbox: { enabled: true, connections: ['default'] } },
  workflow: { outbox: 'required' },
};

export default config;
```

2. Write the rows in a step with `{ transactional: true }`, through ORM models on the workflow connection. Publish with `ctx.emit(name, message)`.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Event, QueueEvent } from '@spinajs/queue';
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public OrderId: string;

  public TotalCents: number;
}

@Event()
export class InvoiceIssued extends QueueEvent {
  public InvoiceId: number;
  public OrderId: string;
}

interface IssueInput {
  orderId: string;
  totalCents: number;
}

@Workflow('issue-invoice')
export class IssueInvoice extends WorkflowDefinition<IssueInput, number> {
  public async run(ctx: WorkflowContext<IssueInput>): Promise<number> {
    const invoiceId = await ctx.step(
      'create-invoice',
      async () => {
        const invoice = await Invoice.create({ OrderId: ctx.input.orderId, TotalCents: ctx.input.totalCents });
        return invoice.Id;
      },
      { transactional: true },
    );

    await ctx.emit('invoice-issued', new InvoiceIssued({ InvoiceId: invoiceId, OrderId: ctx.input.orderId }));

    return invoiceId;
  }
}
```

3. Let consumers drop redeliveries by `MessageId`: turn on `queue.deduplicateEvents` (with `@spinajs/idempotency`) for subscriptions with a `subscriptionId`. It is off by default ([Handle each event once](../../queue/recipes/06-handle-each-event-once.md)).

## How it works

1. A transactional step runs its body and writes its journal row in one transaction on the workflow connection. ORM writes in the body join it. A crash before the commit rolls back both, and the next owner runs the step again; after the commit, a replay returns the journaled invoice id. The write is **exactly once**.
2. `ctx.emit` is a transactional step whose body hands the message to `QueueService.emit()`. With the outbox covering the connection, that writes a `queue_outbox` row in the same transaction as the journal row.
3. The outbox relay publishes the row after the commit, at least once, always with the same `MessageId`. The id is derived from the instance and the journal key, so a retried emit carries the same id too.
4. A replay never emits again: the emit's journal row proves its outbox row was written.

See [`ctx.emit` and the outbox](../05-operations.md#ctxemit-and-the-outbox) and [Transactional steps](../01-steps-and-replay.md#transactional-steps).

## Variations

- **Emit a job instead of an event.** `ctx.emit` takes a `QueueJob` too. A job takes the `MessageId` as its `JobId` when it has none, so `queue.deduplicate` (on by default) skips a delivery of a job that already ended.
- **Several emits at once.** `ctx.all(orders, (order) => ctx.emit('placed', new OrderPlaced({ OrderId: order })))` emits one message per item, each with its own id.
- **Without `'required'`.** Under the default `workflow.outbox: 'when-used'`, the engine boots without the outbox and `ctx.emit` fails the instance with `WorkflowOutboxNotConfigured`.

## Pitfalls

- **Writes to another connection.** Only writes on the workflow connection share the step's transaction. A write to another database, or an HTTP call, in a transactional step is still at least once.
- **`QueueService.emit()` inside a plain step** publishes at once; a crash before the journal row commits publishes again under a new `MessageId`. Use `ctx.emit`.
- **SQLite.** A transaction holds the only writer, so the engine clamps `workflow.concurrency` to 1.
- **Dead outbox rows.** After `queue.outbox.maxAge` (default 24 h) without a successful publish, the relay marks the row `dead`. The workflow has gone on and does not emit again: watch for dead rows and re-drive them.
- **Reused instance ids.** An instance id started again after its rows were deleted derives the same message ids, and consumers that remember them drop the new messages. Do not reuse instance ids.

## See also

- [Operations](../05-operations.md)
- [Send a message only when your transaction commits](../../queue/recipes/05-emit-with-your-transaction.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
- [Process many items in parallel, durably](04-process-items-in-parallel.md)
