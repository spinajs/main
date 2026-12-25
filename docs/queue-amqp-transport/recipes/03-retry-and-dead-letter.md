# Retry and dead-letter messages on RabbitMQ

A failed job or event comes back after a pause and goes to a dead-letter queue once its retries are used up. On RabbitMQ the pause is held by the broker in a TTL retry queue, so a scheduled retry survives an app restart, and a retried event reaches only the subscription that failed. This recipe sets the policy per message, shows the queues it creates, and reads why a message died.

## When to use

- A job calls a service that fails now and then, and should run again after a pause.
- One listener of an event fails while the others succeeded, and only that listener should see the event again.
- Someone must find out which messages gave up, after how many attempts, and with which error.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-amqp-transport`, `@spinajs/di`, and `@spinajs/durable` for `NonRetryableError`.
- A connection set up as in [Connect to RabbitMQ over TLS](01-connect-over-tls.md), and job tracking as in [Run a background job](../../queue/recipes/01-run-a-background-job.md#what-you-need).

## Steps

1. Route the job with `maxRetries`, a `backoff` and a `deadLetterChannel`. Cap an exponential backoff with `maxDelayMs`: each distinct delay is one retry queue on the broker.
2. Route the event with `onEventFailure: 'retry'` and `maxRetries`. Without it, a failed event is acked and dropped.
3. Set `defaultQueueDeadLetterChannel` on the connection. It takes dead letters of messages with no routed one, the dead events here, and bodies that are not a JSON object.
4. Throw from the handler or from `execute()` to fail. Throw `NonRetryableError` for a failure a retry cannot fix: the message is dead-lettered at once.
5. Read the dead-letter queue with a raw `subscribe()` on the connection. The transport's headers are in `message.Headers`.

```ts sample
import { DI } from '@spinajs/di';
import { NonRetryableError } from '@spinajs/durable';
import { Event, IQueueMessage, Job, QueueEvent, QueueHeaders, QueueJob, QueueService } from '@spinajs/queue';

@Job()
export class SendInvoiceMail extends QueueJob {
  public InvoiceId: string;
  public Email: string;

  public async execute(): Promise<unknown> {
    if (!this.Email.includes('@')) {
      throw new NonRetryableError(`Invoice ${this.InvoiceId} has no valid address`);
    }

    const response = await fetch('https://mailer.internal/send', { method: 'POST', body: JSON.stringify({ to: this.Email, invoice: this.InvoiceId }) });
    if (!response.ok) {
      throw new Error(`Mailer answered HTTP ${response.status}`);
    }

    return { sent: true };
  }
}

@Event({ durable: true })
export class InvoicePaid extends QueueEvent {
  public InvoiceId: string;
  public Amount: number;
}

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    routing: {
      SendInvoiceMail: {
        channel: '/queue/invoice-mails',
        maxRetries: 4,
        backoff: { kind: 'exponential', delayMs: 30_000, maxDelayMs: 120_000 },
        deadLetterChannel: '/queue/invoice-mails-dead',
      },
      InvoicePaid: { channel: '/topic/invoices', onEventFailure: 'retry', maxRetries: 3, backoff: { kind: 'fixed', delayMs: 10_000 } },
    },
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqp://rabbitmq.internal/billing',
        login: process.env.RABBIT_USER,
        password: process.env.RABBIT_PASSWORD,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        defaultQueueDeadLetterChannel: '/queue/dead-letter',
      },
    ],
  },
};

export async function startLedger(book: (invoiceId: string, amount: number) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<InvoicePaid>(InvoicePaid, (paid) => book(paid.InvoiceId, paid.Amount), 'ledger-invoice-paid');
}

export interface DeadLetter {
  name: string;
  messageId?: string;
  error?: string;
  attempt?: string;
  from?: string;
}

export async function watchDeadMails(record: (letter: DeadLetter) => Promise<void>) {
  const queue = await DI.resolve(QueueService);

  // each message is acked, and so removed from the queue, once record() resolves
  await queue.get('rabbit').subscribe('/queue/invoice-mails-dead', async (message: IQueueMessage) => {
    const headers = message.Headers ?? {};
    await record({
      name: message.Name,
      messageId: message.MessageId,
      error: headers[QueueHeaders.Error],
      attempt: headers[QueueHeaders.RetryCount],
      from: headers[QueueHeaders.OriginalDestination],
    });
  });
}
```

With this config a failing `SendInvoiceMail` waits 30 s, 60 s, 120 s and 120 s, then goes to `/queue/invoice-mails-dead`. The broker then holds:

| Queue | Created when | Holds |
| --- | --- | --- |
| `/queue/invoice-mails.retry.30000`, `.retry.60000`, `.retry.120000` | the first retry with that delay | mail jobs waiting for their next attempt, durable |
| `/queue/invoice-mails-dead` | the first dead letter | mail jobs that gave up |
| `ledger-invoice-paid.retry.10000` | the first failure of the ledger handler | `InvoicePaid` copies for the ledger only |
| `/queue/dead-letter` | the first dead letter without a routed queue | dead `InvoicePaid` events, unparseable bodies |

## How it works

1. The handler rejects. The transport reads the attempt from the `x-retry-count` header and asks `decideDelivery()` of `@spinajs/queue` for a decision: ack, retry or dead-letter.
2. A retry is published to `<queue>.retry.<delay>`, a queue with `x-message-ttl` set to the delay and the subscription's own queue as its dead-letter target. The original is acked once the broker confirmed the copy.
3. When the TTL runs out, the broker moves the message back to the subscription's queue, at its tail, with `x-retry-count` one higher.
4. A dead letter is published to the dead-letter queue with `x-error`, `x-retry-count` and `x-original-destination`, then the original is acked.
5. When the broker refuses a retry or dead-letter copy, the original is held for 1 s, 2 s, 4 s and so on up to 60 s, then requeued. It is never dropped.

A topic subscription has a queue of its own, so its retry queue leads back to it alone: the billing service's copy of an event is not redelivered to the warehouse service. For the same reason `queue.deduplicateEvents` accepts AMQP connections ([Event deduplication](../../queue/12-event-deduplication.md)).

Every step, the headers and the hooks: [Retry and dead-letter](../04-retry-and-dead-letter.md). The rules of the decision: [Delivery contract](../../queue/11-delivery-contract.md).

## Variations

- **Exponential from the connection.** Without a route `backoff`, the delay is `retryDelay × 2^(attempt - 1)` ms from the connection's `retryDelay`; with `retryDelay` unset or `0`, retries come back at once.
- **One alert per job.** Override `onFailed(err, ctx)` on the job and act when `ctx.isFinal` is `true`; see [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md).
- **Dead-letter some errors at once.** Besides `NonRetryableError`, override `handleFailedMessage()` in a subclass to dead-letter an error class of your choice; see [Failure policy: custom implementation](../04-retry-and-dead-letter.md#failure-policy-custom-implementation).
- **Handle each event once.** With `queue.deduplicateEvents: true` and `@spinajs/idempotency`, a named subscription runs its handler once per `MessageId`; see [Event deduplication](../../queue/12-event-deduplication.md).

## Pitfalls

- **Every distinct delay creates a durable retry queue** that stays on the broker. An uncapped exponential backoff with many retries leaves one queue per step; cap it with `maxDelayMs` or use `kind: 'fixed'`.
- **Without a dead-letter queue, a message that gives up is dropped** with only a warning in the log. Set `defaultQueueDeadLetterChannel` on every connection.
- **Re-emitting a dead job with its `JobId` runs nothing** while `queue.deduplicate` is on (the default): the job's tracking row is `dead`, so the delivery is acked without running. Emit a new job instead.
- **A handler on the dead-letter queue that throws** has its message decided like any other: it is retried or dead-lettered into that same queue, and its `x-error` (on a dead letter also `x-original-destination`) now describes the watcher's failure. Make the handler fail only when you want the message kept there.
- **Retries have no jitter.** Messages that failed together, for example during an outage of the mail server, come back together.
- **A non-durable subscription's retries die with it.** Its queue is deleted when the consumer goes, and a retry that expires later is dropped by the broker.
- **Delayed delivery at emit is not supported.** Retry delays work through the TTL queues, but `ScheduleDelay` on a new message is ignored.

## See also

- [Retry and dead-letter](../04-retry-and-dead-letter.md)
- [Delivery contract](../../queue/11-delivery-contract.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [Fan out events and share jobs across workers](02-fan-out-events-and-share-jobs.md)
