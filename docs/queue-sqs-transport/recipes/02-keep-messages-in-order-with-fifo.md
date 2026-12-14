# Keep each order's messages in order with a FIFO queue

A standard SQS queue may deliver messages out of order and more than once. A FIFO queue keeps the order within a message group and drops a repeated send. Route the message to a `.fifo` queue URL, name the field that groups it with `groupBy`, and every order's status changes are handled in the order they were emitted, while different orders still go in parallel across workers.

## When to use

- The messages of one entity must be handled in order: `paid` before `shipped` for one order, balance changes of one account.
- A producer may emit the same message twice (a retried request, an outbox relay that resends) and the second send should not reach the queue.
- Order matters per entity, not across the whole queue.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-sqs-transport`, a connection as in [Connect to Amazon SQS](01-connect-to-sqs.md).
- A FIFO queue: its name ends with `.fifo` and it is created with `FifoQueue: 'true'`. Content-based deduplication is not needed; the transport sends a deduplication id.

## Steps

1. Give the message a field that names the group: here `OrderId`. A non-empty string or a finite number works.
2. Route the message to the `.fifo` URL with `groupBy: 'OrderId'`. The transport sends a URL that ends with `.fifo` with `MessageGroupId` = the field's value and `MessageDeduplicationId` = the message's `MessageId`.
3. To make a repeated emit a duplicate SQS drops, set a `MessageId` built from the fact itself. An emit without one gets a random uuid, so two emits are two messages.
4. Consume as usual. A consumer needs no `groupBy`.

```ts sample
import '@spinajs/queue-sqs-transport';
import { DI } from '@spinajs/di';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';

// config/queue.ts
export const config = {
  queue: {
    default: 'sqs',
    routing: {
      OrderStatusChanged: {
        channel: 'https://sqs.eu-central-1.amazonaws.com/123456789012/order-status.fifo',
        groupBy: 'OrderId',
      },
    },
    connections: [{ service: 'SqsQueueClient', name: 'sqs', options: { region: 'eu-central-1', maxMessages: 1 } }],
  },
};

@Event()
export class OrderStatusChanged extends QueueEvent {
  public OrderId: number;
  public Status: 'paid' | 'packed' | 'shipped';
}

export async function changeStatus(orderId: number, status: 'paid' | 'packed' | 'shipped') {
  // the same change emitted twice within SQS's deduplication window reaches the queue once
  await OrderStatusChanged.emit({ OrderId: orderId, Status: status, MessageId: `order-${orderId}-${status}` });
}

export async function startShippingWorker(apply: (orderId: number, status: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<OrderStatusChanged>(OrderStatusChanged, (e) => apply(e.OrderId, e.Status));
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant C as SqsQueueClient
  participant Q as order-status.fifo
  participant W as Worker
  App->>C: emit OrderStatusChanged (OrderId 7, paid)
  C->>C: groupIdOf reads routing groupBy -> MessageGroupId 7
  C->>Q: SendMessage(MessageGroupId 7, MessageDeduplicationId order-7-paid)
  App->>C: emit OrderStatusChanged (OrderId 7, shipped)
  C->>Q: SendMessage(MessageGroupId 7, MessageDeduplicationId order-7-shipped)
  W->>Q: ReceiveMessage
  Q-->>W: order-7-paid
  W->>Q: DeleteMessage after the handler resolves
  W->>Q: ReceiveMessage
  Q-->>W: order-7-shipped
```

- `sendParams()` builds the parameters of every URL before any send. On a `.fifo` URL, `groupIdOf()` reads the route's `groupBy` and the field's value; a number becomes its decimal string.
- A `MessageId` SQS would refuse as a deduplication id (over 128 characters, or a character other than ASCII letters, digits and punctuation) is sent as its SHA-256 in hex, so one `MessageId` still gives one deduplication id.
- SQS hands out the next message of a group only when the one before it is deleted or its visibility timeout ends. Other groups go to other workers meanwhile.
- On the consumer the message is handled like one from a standard queue.

Details and every error text: [FIFO queues](../02-publishing-messages.md#fifo-queues).

## Variations

- **Group by something the message does not carry.** Override `groupIdOf()` in a subclass of `SqsQueueClient`, for example to group by tenant: [Choose the FIFO group yourself](../04-extending-the-sqs-client.md#choose-the-fifo-group-yourself).
- **Retries that keep the order.** In `retryMode: 'transport'` a failed FIFO message is not sent again: the transport extends its visibility by the backoff, so it stays first in its group, and checks the queue's redrive policy at `consume()`. See [Retry and dead-letter failed SQS messages](03-retry-and-dead-letter.md).
- **Emit inside a transaction.** With the [outbox](../../queue/recipes/05-emit-with-your-transaction.md), the relay publishes the row with the `MessageId` it was stored under, so a publish repeated after a relay crash is a duplicate SQS drops within its deduplication window.

## Pitfalls

- **A route without `groupBy` fails `emit()`** with `InvalidArgument` (`<Name>: a message sent to an SQS FIFO queue needs queue.routing.<Name>.groupBy ...`), before anything is sent to any URL. The same happens when the field is empty, or holds a space or a non-ASCII character. Under the outbox this throw comes from the relay, after the commit.
- **A group field every message shares** (`groupBy: 'Name'`) turns the queue into one ordered stream, handled one message at a time.
- **`ScheduleDelay` is ignored** on a FIFO queue: SQS takes no per-message delay there, so the transport logs a warning and sends at once.
- **`maxMessages` above 1 can break the order after a failure.** A batch can hold two messages of one group; the second is handled even when the first failed and waits for redelivery. Keep the default `maxMessages: 1` on FIFO connections.
- **Order holds per URL.** A route that fans out to several queues keeps the order inside each queue, not across them.
- **A dead-letter queue of a FIFO queue must be FIFO too**, as AWS requires.

## See also

- [Publishing messages](../02-publishing-messages.md#fifo-queues)
- [Consuming messages](../03-consuming-messages.md#fifo-queues-in-transport-mode)
- [Message ids and headers](../../queue/13-message-ids-and-headers.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
