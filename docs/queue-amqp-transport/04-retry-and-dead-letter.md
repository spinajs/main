# Retry and dead-letter

Every delivery is acked manually. A handler that resolves acks the message. A failed delivery is decided by the [delivery decision](../queue/11-delivery-contract.md) of `@spinajs/queue` (`decideDelivery()`), which this transport executes: a retry goes through a broker-side TTL queue into the subscriber's own queue, a dead letter goes to a dead-letter queue, and a dropped event is acked. A message whose body is not a JSON object goes straight to the dead-letter queue.

## How it works

1. The consumer started by `startConsumer()` receives a delivery. A `null` delivery (consumer cancelled by the broker) is ignored.
2. It reads the body and the standard headers with [`parseQueueMessage()`](../queue/04-transports.md#the-transport-contract) of `@spinajs/queue`; `CreatedAt` becomes a luxon `DateTime`. A body that is not a JSON object (`{not json`, `null`, `5`, `[]`) is decided as an `UnparseableMessageError` of a stand-in message with no name, so only the connection's `defaultQueueDeadLetterChannel` applies; see step 7.
3. It calls the subscription callback. For `QueueService` subscriptions that runs the handler or `QueueJob.execute()` and rethrows job errors after recording the attempt.
4. The callback resolves: the message is acked on the channel it was delivered on (`settleMessage()`), even when a reconnect has replaced `ConsumeChannel` meanwhile.
5. The callback rejects: `handleFailedMessage()` runs.
   - An error with `crash: true` is logged and the delivery stays unsettled (see [Important behaviour](#important-behaviour)).
   - Otherwise it calls `decideDelivery(message, attempt, err, resolveDeliveryPolicy(this, message))`, where `attempt` is the `x-retry-count` header (`0` when missing). A message consumed from a topic channel is decided as an event, whatever its type. `executeDecision()` carries the answer out: `ack` acks (a dropped event is logged as a warning), `retry` and `dead-letter` go to `executeCopy()`, which runs `retryJob()` (step 6) or `deadLetterRaw()` with `x-original-destination` set to the subscribed channel (step 7).
6. `retryJob()` declares the retry queue `<queue>.retry.<delay>` of the subscription's own queue: the work queue for a `/queue/…` channel, the subscription queue for a topic. It publishes the original body there on the confirm channel with the decision's headers, and acks the original once the broker confirmed the copy. When the TTL expires, the broker dead-letters the message back into the subscription's queue through the default exchange. If declaring or publishing fails, the original is held, then nacked **with** requeue (`requeueLater()`, see [Important behaviour](#important-behaviour)).
7. `deadLetterRaw()` with a dead-letter channel declares it as a durable queue, publishes the body with the decision's headers on the confirm channel, and acks the original once the broker confirmed it. If that fails, the original is held and then nacked with requeue (`requeueLater()`), and its redelivery is dead-lettered again without running the handler (see [Important behaviour](#important-behaviour)). With no dead-letter channel it logs a warning and acks: the message is dropped.

```mermaid
sequenceDiagram
  participant W as work queue /queue/mails
  participant C as AmqpQueueClient
  participant H as handler
  participant R as /queue/mails.retry.1000
  participant D as dead-letter queue
  W->>C: deliver (x-retry-count 0)
  C->>H: callback(message)
  H-->>C: rejects
  C->>R: publish (x-retry-count "1"), ack original on confirm
  Note over R: TTL 1000 ms expires
  R->>W: dead-lettered back by the broker
  W->>C: deliver (x-retry-count "1")
  C->>H: callback(message)
  H-->>C: rejects, no retries left
  C->>D: publish (x-error, x-retry-count, x-original-destination), ack original on confirm
```

### Backoff

The delay of a retry is the decision's `delayMs`, from the route's `backoff` ([Delivery contract](../queue/11-delivery-contract.md#routing-options)). Without one, `resolveDeliveryPolicy()` uses `{ kind: 'exponential', delayMs: retryDelay }`: `retryDelay × 2^(attempt - 1)` ms, or `0` when `retryDelay` is `0` or unset.

| Attempt | `retryDelay: 1000` | `backoff: { kind: 'fixed', delayMs: 5000 }` |
| --- | --- | --- |
| 1 | `1000` ms, queue `<q>.retry.1000` | `5000` ms, queue `<q>.retry.5000` |
| 2 | `2000` ms, queue `<q>.retry.2000` | `5000` ms |
| 3 | `4000` ms, queue `<q>.retry.4000` | `5000` ms |

### Event retries

A failed event is dropped by default. Routed with `onEventFailure: 'retry'`, it is retried like a job, up to the route's `maxRetries`, into the failing subscriber's own queue: the TTL queue dead-letters into that subscription queue, so the other subscribers of the topic do not see the copy. Every subscription has a queue of its own, so `RedeliversFailedEvents` is `true` and `queue.deduplicateEvents` accepts AMQP connections ([Event deduplication](../queue/12-event-deduplication.md)).

### `RedeliverLater`

The queue's own `RedeliverLater` (an in-flight duplicate or a failed dedup claim, `isQueueRedelivery()`) is a forced retry: it is not counted, and `x-retry-count` stays as received. Its delay is arbitrary, so `forcedDelayBucket(delayMs)` rounds it up to `250 ms × 2^n`. That gives a work queue at most 20 retry queues for forced delays, and the last bucket is 131 072 000 ms, about 36 hours. A forced redelivery can therefore arrive up to twice as late as asked, never earlier for a delay up to that last bucket. A longer delay comes back after about 36 hours. A failed claim waits 1 s, 2 s, 4 s ... up to 64 s, each an exact bucket, and every forced copy carries `x-forced-count`.

A `RedeliverLater` a handler throws is a counted retry: it goes through `<queue>.retry.<delayMs>` with the handler's exact delay, raises `x-retry-count`, and is dead-lettered once the route's `maxRetries` is used up, for an event under `onEventFailure: 'drop'` too.

### Retry queues

| Queue | Declared by | Options |
| --- | --- | --- |
| `<queue>.retry.<delay>` of a durable queue (every `/queue/…` channel, a durable topic subscription) | `assertRetryQueue()`, once per connection | `durable: true`, `x-message-ttl: <delay>`, `x-dead-letter-exchange: ''`, `x-dead-letter-routing-key: <queue>` |
| `<queue>.retry.<delay>` of a non-durable topic subscription | `assertRetryQueue()`, before every publish | `durable: true`, the three arguments above, `x-expires: max(2 × delay, 60000)` |
| `spinajs.<queue>.retry.<delay>` of a server-named `amq.*` queue | as above | as above; RabbitMQ refuses to declare `amq.*` names |
| dead-letter channel | `assertQueue()` | `durable: true` |

Every retry queue is durable, because RabbitMQ 4.3 and later refuse to declare a transient queue that is not exclusive. The retry queue of a non-durable subscription expires instead, so a restart does not leak it; its copies are not persistent. RabbitMQ deletes a queue with `x-expires` that saw no consumer, no `basic.get` and no redeclare for that long, and a publish does not count. The transport therefore declares an expiring retry queue again before every publish: the redeclare renews the lease, which outlives the message (`x-expires >= 2 × delay`). The redeclare costs one round trip, on the failure path of non-durable subscriptions only.

A non-durable subscription queue is deleted when its consumer goes (`autoDelete`, or `exclusive` for a subscription without `subscriptionId`). A retry that expires after that is dropped by the broker, as is every event published to that subscriber meanwhile.

### Headers

| Header | Set on | Value |
| --- | --- | --- |
| `x-retry-count` | retry copies and dead letters | the next attempt for a retry, the last attempt for a dead letter, as a string; absent for an unparseable body |
| `x-forced-count` | forced retry copies, and the next other copy | the received count plus one on a forced retry; `0` on the next decision that is not one |
| `x-error` | retry copies and dead letters | the error message; for an unparseable body it starts with `unparseable message body:` |
| `x-spinajs-message-id` | retry copies and dead letters | the message's `MessageId`, when it has one |
| `x-original-destination` | dead letters | the subscribed channel |

`x-retry-count` is written as a string and read as a string or a number. Retry and dead-letter copies keep the original headers and have `contentType: application/json`. Retried copies also keep their `priority`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `queue.connections[].retryDelay` | `number` (ms) | `0` | integer `>= 0` | Base of the default exponential backoff. Also the base delay of emit retries; see [Publishing](03-publishing.md). |
| `queue.connections[].defaultQueueDeadLetterChannel` | `string` | none | a work-queue channel | Dead-letter queue for messages with no routed one, and for unparseable messages. Unset means drop. |
| `queue.routing.<Name>.deadLetterChannel` | `string` | none | a work-queue channel | Dead-letter queue for one message class. |
| `queue.routing.<Name>.backoff` | `{ kind, delayMs, maxDelayMs? }` | exponential from `retryDelay` | `kind: 'fixed' \| 'exponential'`, integers `>= 0` | The delay before each retry. |
| `queue.routing.<Name>.onEventFailure` | `'drop' \| 'retry'` | `'drop'` | | `'retry'` retries a failed event into the failing subscriber's queue. |
| `RetryCount` on the job | `number` | route's `maxRetries`, else `0` | `>= 0` | Retries after the first execution; set when emitting. |
| `queue.routing.<Name>.maxRetries` | `number` | `undefined` | integer `>= 0` | Retries for a job emitted without `RetryCount`, and for an event under `onEventFailure: 'retry'`; see [Connections and routing](../queue/02-connections-and-routing.md). |

```ts
// config/queue.ts
export default {
  queue: {
    routing: {
      SendInvoiceMail: { channel: '/queue/mails', deadLetterChannel: '/queue/mails-dead', backoff: { kind: 'fixed', delayMs: 60_000 } },
      InvoicePaid: { channel: '/topic/invoices', onEventFailure: 'retry', maxRetries: 3, backoff: { kind: 'fixed', delayMs: 5000 } },
    },
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'rabbit',
        host: 'amqp://rabbitmq.internal',
        retryDelay: 1000,
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        defaultQueueDeadLetterChannel: '/queue/dead-letter',
      },
    ],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Retry schedule | `queue.routing.<Name>.backoff`, read by `resolveDeliveryPolicy(client, message)` from `@spinajs/queue` | exponential from `retryDelay` | fixed, capped with `maxDelayMs`; any other schedule by overriding `retryJob()` ([sample](05-extending-the-amqp-client.md#a-retry-schedule-of-your-own)) | Set the route's `backoff`; each distinct delay creates one retry queue |
| Failure policy | `protected handleFailedMessage(msg, message, descriptor, err, consumeChannel?)` | crash left unsettled, everything else through `decideDelivery()` | dead-letter some errors at once | Override; call `super.handleFailedMessage(...)` for the default path. Pass `consumeChannel` (the delivering channel) on |
| Decision execution | `protected executeDecision(msg, message, descriptor, decision, consumeChannel?)` | ack, or `executeCopy()` | | Override, or call it with a decision of your own |
| Copy execution | `protected executeCopy(msg, message, descriptor, decision, consumeChannel?)` | `retryJob()` or `deadLetterRaw()`; when the promise of either rejects, remembers the decision in `RefusedCopies` and calls `requeueLater()` | | Override; a redelivery whose copy was refused enters here with the remembered decision |
| Retry publish | `protected retryJob(msg, message, descriptor, decision, consumeChannel?)` | confirmed publish to the TTL queue, then ack | | Override, eg. to add headers |
| Requeue | `protected requeueMessage(channel, msg)` | nack with requeue on the delivering channel; a closed channel is logged | | Override |
| Held requeue | `protected requeueLater(channel, msg, delay)` | holds the delivery for `delay` ms, then `requeueMessage()`; `dispose()` cancels it | | Override; schedule through `this.RefusedCopies.later(delay, run)`, whose timers `dispose()` clears |
| Delivery key | `protected deliveryKeyOf(queue, msg)` | the consumed queue and `deliveryIdOf(msg)`; `undefined` without an id | | Override; keep the key per queue |
| Delivery id | `protected deliveryIdOf(msg)` | `messageId` of the delivery, else its `x-spinajs-message-id` header | a broker-specific id | Override |
| Dead-letter publish | `protected deadLetterRaw(msg, dlq, channel, headers, consumeChannel?): Promise<void>` | confirmed publish to the queue, then ack; ack only when `dlq` is unset. Rejects, with `msg` unsettled, when the broker refused the copy | send to an exchange, store in a DB | Override; ack `msg` with `settleMessage(consumeChannel, msg, true)`, or reject to have it held and requeued |
| Ack / nack | `protected settleMessage(channel, msg, ack)` | ack, or nack without requeue, on the delivering channel; a closed channel is logged | | Override |
| Retry queue declaration | `protected assertRetryQueue(workQueue, delay, durable): Promise<string>` | TTL queue per queue and delay | | Override; keep `x-dead-letter-routing-key` pointing at `workQueue` |
| Dead-letter channel lookup | `public getDeadLetterChannelForMessage(message)` (from `QueueClient`) | routed `deadLetterChannel`, else `defaultQueueDeadLetterChannel` | | Override |

### Failure policy: custom implementation

Override `handleFailedMessage()` to change what happens after a handler fails. The sample dead-letters `InvalidArgument` errors at once, which a retry cannot fix, events included, and leaves every other failure to the delivery decision.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { IQueueMessage, QueueClient, QueueHeaders, retryCountOf } from '@spinajs/queue';
import { AmqpQueueClient, AmqpSubscription } from '@spinajs/queue-amqp-transport';
import { Channel, ConsumeMessage } from 'amqplib';

@NewInstance()
@Injectable(QueueClient)
export class StrictAmqpQueueClient extends AmqpQueueClient {
  protected handleFailedMessage(msg: ConsumeMessage, message: IQueueMessage, descriptor: AmqpSubscription, err: unknown, consumeChannel?: Channel): void {
    if (!(err instanceof InvalidArgument)) {
      super.handleFailedMessage(msg, message, descriptor, err, consumeChannel);
      return;
    }

    const headers = { [QueueHeaders.Error]: err.message, [QueueHeaders.RetryCount]: String(retryCountOf(msg.properties.headers)) };
    this.executeDecision(msg, message, descriptor, { action: 'dead-letter', channel: this.getDeadLetterChannelForMessage(message), reason: 'non-retryable', headers }, consumeChannel);
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'rabbit',
    connections: [
      {
        service: 'StrictAmqpQueueClient',
        name: 'rabbit',
        host: 'amqp://rabbitmq.internal',
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
        defaultQueueDeadLetterChannel: '/queue/dead-letter',
      },
    ],
  },
};
```

## Important behaviour

- Retry and dead-letter copies go through the confirm channel and the original is acked only after the broker confirmed the copy. A reconnect between the two leaves both: the copy is on the broker and the original is redelivered, so the job can run once more.
- **A retry copy the broker refused is requeued, never dropped.** When declaring the retry queue or publishing the copy fails, the original is held, then nacked with requeue (`requeueLater()`). Its redelivery on the same queue, recognised by its message id, publishes the refused decision again (`executeCopy()`) without running the handler: the copy's `x-retry-count` was never written, so another run would count only against the job row, which would turn `dead` after `MaxAttempts` refused rounds and ack the next delivery without a dead letter. The hold is 1 s, then 2 s, 4 s and so on up to 60 s for each refused copy of the delivery in a row (counted per queue and message id in `RefusedCopies`, reset once a copy is accepted, forgotten 60 s after a requeue whose delivery did not come back), so a broker that keeps refusing publishes gets one publish attempt per hold instead of a tight loop. The held delivery keeps its prefetch slot meanwhile. With the default prefetch of 1 the subscription receives nothing else while it is held; with prefetch N, N held deliveries stop it until the first hold ends. A delivery without a message id is held 1 s every time. A failed declare usually closes the channel, and then the broker requeues on its own.
- **A dead-letter copy the broker refused is requeued, never dropped.** The work queues this transport declares have no `x-dead-letter-exchange`, so a nack without requeue would discard the message. The delivery is held for 1 s, then 2 s, 4 s and so on up to 60 s for each refusal in a row (it keeps its prefetch slot meanwhile, so with the default prefetch of 1 the subscription receives nothing else), then nacked with requeue. Its redelivery on the same queue, recognised by its message id, is dead-lettered again without running the handler: a job's tracking row is `dead` by then, and the queue would ack the redelivery without writing the dead letter. The client keeps the refused dead letters in memory (`RefusedCopies`), keyed by queue and message id, because a topic hands the same message id to every subscription's queue and another subscription's copy must still run its handler. An entry is dropped once its dead letter is written, or when the delivery has not come back within 60 s of its requeue. After a restart, for a message without a message id, when the requeued delivery reaches another consumer of the queue (another process, or another client of this one), or comes back more than 60 s after its requeue, the redelivery runs the handler again: an event is decided again and dead-lettered, but a job finds its row `dead` and is acked without a dead letter. `dispose()` cancels the held requeues; closing the channel hands those deliveries back to the broker.
- **A crash is never decided.** An error with `crash: true` is logged as an error and the delivery stays unsettled: no ack, no nack, no copy. The broker redelivers it once the channel closes. Until then the subscription holds that delivery, one prefetch slot; with the default `options.prefetch` of 1 the subscription receives nothing more until the channel closes. RabbitMQ bounds the wait: its delivery acknowledgement timeout (`consumer_timeout`, 30 minutes by default) closes the channel. The client then reconnects the whole connection, the crashed delivery comes back, and the deliveries other subscriptions on that channel had in flight are requeued and run again. Outside tests only `FaultInjector` produces such an error.
- A job that fails with `NonRetryableError` or `PermanentJobFailure` is dead-lettered on its first failure, whatever retries are left, and `QueueService` marks its row `dead`.
- `RetryCount` is read from the message body; the attempt count from the `x-retry-count` header. A job emitted without `RetryCount` is retried `queue.routing.<Name>.maxRetries` times, or never when the route sets none.
- A job consumed from a topic channel is decided as an event: dropped unless its route says `onEventFailure: 'retry'`.
- Retries have no jitter. Messages that failed together are retried together.
- Every distinct delay creates a retry queue. A durable one stays on the broker; a non-durable one expires.
- An unparseable message always goes to `defaultQueueDeadLetterChannel`; routed dead-letter channels are not used for it, because the message name is unknown.
- A retried message re-enters at the tail of its queue, behind messages queued meanwhile.
- `QueueService` writes the attempt and the `retrying` or `dead` status to the job row before the transport retries; the two counters agree as long as `RetryCount` is not changed between attempts. A refused retry copy does not break that: the redelivery replays the refused decision instead of running the job again. While the broker keeps refusing, the job row stays `retrying` with its attempt unchanged and the delivery is held and replayed without limit; only the error log shows it. After a restart, for a message without a message id, or when the redelivery reaches another consumer or comes back more than 60 s after its requeue, the job runs again and the row counts one attempt the transport does not.
- Acks and nacks go to the channel that delivered the message. When a handler finishes after a reconnect, that channel is closed: the ack fails with a logged warning and the broker, which has already requeued the original, delivers it again; job deduplication in `QueueService` covers finished jobs.

## Best practices

- Always set `defaultQueueDeadLetterChannel`; without it, poison messages and exhausted jobs are dropped with only a log line.
- Set `retryDelay` or a route's `backoff` when jobs call flaky services. With `0`, retries come back at once and burn through `RetryCount` in milliseconds.
- Watch the dead-letter queue size in the broker. Read `x-error`, `x-retry-count` and `x-original-destination` to see why, after how many attempts and from where a message died.
- Re-publish dead-lettered jobs to their work queue after a fix, with `x-retry-count` removed so they get their full retries again.

## Patterns and antipatterns

```ts
// Don't: catch every error inside the job; the transport sees success and never retries
public async execute() {
  try {
    await this.callPaymentProvider();
  } catch (err) {
    console.error(err);
  }
}

// Do: let the error reach the transport so it retries, then dead-letters
public async execute() {
  await this.callPaymentProvider();
}
```

## Examples

### Retry a payment capture three times, one minute apart and doubling

```ts sample
import { Job, QueueJob } from '@spinajs/queue';

@Job()
export class CapturePayment extends QueueJob {
  public PaymentId: string;

  public async execute(): Promise<unknown> {
    const response = await fetch(`https://payments.internal/captures/${this.PaymentId}`, { method: 'POST' });
    if (!response.ok) {
      throw new Error(`Capture of ${this.PaymentId} failed with HTTP ${response.status}`);
    }

    return { captured: true };
  }
}

// config/queue.ts
export const config = {
  queue: {
    default: 'payments',
    routing: {
      CapturePayment: { channel: '/queue/payment-captures', deadLetterChannel: '/queue/payment-captures-dead' },
    },
    connections: [
      {
        service: 'AmqpQueueClient',
        name: 'payments',
        host: 'amqp://rabbitmq.internal',
        retryDelay: 60_000, // retries after 1, 2 and 4 minutes
        defaultTopicChannel: '/topic/default',
        defaultQueueChannel: '/queue/default',
      },
    ],
  },
};

export async function capture(paymentId: string) {
  return CapturePayment.emit({ PaymentId: paymentId, RetryCount: 3 });
}
```

## Related

- [Delivery contract](../queue/11-delivery-contract.md): the decision this transport executes, its rules and the conformance cases.
- [Channel topology](02-channel-topology.md): the work queues and consumers this flow runs on.
- [Publishing](03-publishing.md): `retryDelay` also drives emit retries.
- [Extending the AMQP client](05-extending-the-amqp-client.md): registering a subclass such as `StrictAmqpQueueClient`.
- [`@spinajs/queue`](../queue/README.md): job tracking, `QueueJob.onFailed()` and the `retrying` and `dead` statuses.
