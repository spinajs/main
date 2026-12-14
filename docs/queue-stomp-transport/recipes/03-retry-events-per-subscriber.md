# Retry failed events per subscriber with virtual topics

A topic gives every subscriber its own copy of an event, but on a plain STOMP topic a failed handler cannot be retried for that subscriber alone, and every replica of a service gets every event. ActiveMQ virtual topics fix both: each subscriber consumes its own queue, replicas share it, and a failed event is retried with backoff into that queue only, then dead-lettered.

## When to use

- Several services react to one event, and one of them failing must not replay the event to the others.
- A listening service runs as several replicas, and each event should run once per service, not once per replica.
- A failed event handler must be retried with backoff and end up in a dead-letter channel, as jobs do.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-stomp-transport`
- ActiveMQ Classic, which copies `VirtualTopic.<name>` into `Consumer.<id>.VirtualTopic.<name>` queues by default. For retry delays the broker needs scheduler support on (`schedulerSupport="true"`); without it a retry is delivered at once.
- A connection as in [Connect to a STOMP broker over WebSocket](01-connect-to-a-stomp-broker.md). Job retries need none of this; see [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md).

## Steps

1. Turn on `options.virtualTopics` on the connection.
2. Route the event to a `/topic/VirtualTopic.<name>` channel with `onEventFailure: 'retry'`, `maxRetries`, a `backoff` and a `deadLetterChannel`.
3. Consume it in each service under its own `subscriptionId` (`ledger`, `receipts`). Every replica of a service uses the same id.
4. Emit it with `Persistent: true`, so a copy the broker refuses lands in its dead-letter queue instead of being discarded.

```ts sample
import '@spinajs/queue-stomp-transport';
import { DI } from '@spinajs/di';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';

// config/queue.ts
export const config = {
  queue: {
    default: 'broker',
    routing: {
      InvoicePaid: {
        channel: '/topic/VirtualTopic.invoices.paid',
        onEventFailure: 'retry',
        maxRetries: 4,
        backoff: { kind: 'exponential', delayMs: 5000, maxDelayMs: 60_000 },
        deadLetterChannel: '/queue/invoices.paid.dlq',
      },
    },
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'wss://mq.internal.example.com:61619/ws',
        login: 'billing',
        password: process.env.MQ_PASSWORD,
        options: { virtualTopics: true },
      },
    ],
  },
};

@Event()
export class InvoicePaid extends QueueEvent {
  public InvoiceId: string;
  public AmountCents: number;
}

export async function markInvoicePaid(invoiceId: string, amountCents: number) {
  await InvoicePaid.emit({ InvoiceId: invoiceId, AmountCents: amountCents, Persistent: true });
}

// ledger service: its replicas share /queue/Consumer.ledger.VirtualTopic.invoices.paid
export async function startLedger(book: (invoiceId: string, cents: number) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<InvoicePaid>(InvoicePaid, (e) => book(e.InvoiceId, e.AmountCents), 'ledger');
}

// receipts service: consumes /queue/Consumer.receipts.VirtualTopic.invoices.paid
export async function startReceipts(sendReceipt: (invoiceId: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<InvoicePaid>(InvoicePaid, (e) => sendReceipt(e.InvoiceId), 'receipts');
}
```

When the receipts mail server is down, only the receipts service sees `InvoicePaid` again: after 5 s, 10 s, 20 s and 40 s. After the fourth retry the event goes to `/queue/invoices.paid.dlq`. The ledger handled it once and is not involved.

```mermaid
flowchart LR
  E[InvoicePaid.emit] --> T["/topic/VirtualTopic.invoices.paid"]
  T --> L["/queue/Consumer.ledger.VirtualTopic.invoices.paid"]
  T --> R["/queue/Consumer.receipts.VirtualTopic.invoices.paid"]
  L --> L1[ledger replica 1]
  L --> L2[ledger replica 2]
  R --> R1[receipts replica]
  R1 -->|handler fails| R
  R1 -->|retries used up| D["/queue/invoices.paid.dlq"]
```

## How it works

- With `virtualTopics: true`, `subscribe()` maps a subscription with a `subscriptionId` on `/topic/VirtualTopic.<name>` to the consumer queue `/queue/Consumer.<subscriptionId>.VirtualTopic.<name>` (`consumerQueueOf()`). It subscribes to that queue with `client-individual` acks, so replicas with the same id compete for its messages.
- A failed handler goes through `decideDelivery()`. Under `onEventFailure: 'retry'` it answers retry while `x-retry-count` is below `maxRetries`, and dead-letter after that or at once for a `NonRetryableError`.
- A retry is republished into the consumer queue with `x-retry-count`, `x-error`, `persistent: true` and `AMQ_SCHEDULED_DELAY` set to the backoff. The original is acked only after the broker sends a receipt for that publish.
- A dead letter is published to the route's `deadLetterChannel` (else the connection's `defaultQueueDeadLetterChannel`) with `x-error`, `x-retry-count` and `x-original-destination`, then the original is acked.

Every rule and header: [Consuming, retries and dead letters](../03-consuming-retries-and-dead-letters.md#virtual-topics) and [Delivery contract](../../queue/11-delivery-contract.md).

## Variations

- **Handle each event once per subscriber.** `queue.deduplicateEvents` accepts a STOMP connection only with `virtualTopics` on, because a duplicate in flight is put back into the consumer queue. See [Handle each event once](../../queue/recipes/06-handle-each-event-once.md).
- **Re-drive a dead letter.** For a consumer-queue subscription, `x-original-destination` is the topic. Publishing the body there reaches every subscriber again; publish it to `/queue/Consumer.receipts.VirtualTopic.invoices.paid` to reach only the one that failed.
- **A queue channel instead.** An event routed to a `/queue/...` channel retries into that queue without virtual topics, but then the consumers share one copy instead of getting one each.
- **More parallel work per replica.** `options.prefetch` (default `1`) is how many unacked messages ActiveMQ hands each subscription at once.

## Pitfalls

- **Other named topic subscriptions on the same connection.** With `virtualTopics` on, a `subscriptionId` on a topic that is not `/topic/VirtualTopic.*` makes `subscribe()`, and so `consume()`, throw `InvalidArgument`. Route those events to virtual topics too, or move them to a second connection.
- **A `subscriptionId` with `.`, `*`, `>` or `,`.** It is one element of the consumer queue's name, so `subscribe()` refuses it with `InvalidArgument`.
- **`onEventFailure: 'retry'` without a consumer queue.** A plain topic, a missing `subscriptionId` or `virtualTopics` off makes `consume()` throw `InvalidArgument` at boot.
- **Moving a durable topic subscription.** The old durable subscription keeps collecting messages on the broker. Before you switch, remove it from the old deployment, while it still consumes the old channel, with `unsubscribe(channel, true)` on its `StompQueueClient`.
- **Consumer queues outlive their subscribers.** A queue keeps collecting messages after its service is gone; `unsubscribe()` only stops consuming it. Delete it in the broker console.
- **Non-persistent events and NACKs.** When a retry or dead-letter publish fails or gets no receipt within `receiptTimeout`, the original is nacked. ActiveMQ never redelivers a NACK: it moves a persistent message to `DLQ.<queue>` and, with default settings, discards a non-persistent one. Emit with `Persistent: true`, or set `processNonPersistent="true"` as in [NACK on ActiveMQ](../03-consuming-retries-and-dead-letters.md#nack-on-activemq).

## See also

- [Consuming, retries and dead letters](../03-consuming-retries-and-dead-letters.md)
- [Delivery contract](../../queue/11-delivery-contract.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [Notify several services with one event](../../queue/recipes/02-broadcast-an-event.md)
- [Keep working through broker restarts](02-keep-working-through-broker-restarts.md)
