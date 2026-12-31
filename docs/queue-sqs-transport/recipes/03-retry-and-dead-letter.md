# Retry and dead-letter failed SQS messages

A handler that throws must run again later, and a message that keeps failing must end in a dead-letter queue instead of cycling until the retention period ends. On SQS you choose who does that per connection: the queue's own visibility timeout and redrive policy (`retryMode: 'redrive'`, the default), or the transport, by the shared retry rule of `@spinajs/queue` with backoff, a retry count per route and dead letters that say why they failed (`retryMode: 'transport'`).

## When to use

- A job calls something that fails now and then, and a pause before the next attempt helps.
- Someone must find the messages that gave up, with the error that killed them.
- You run the same code on SQS and on STOMP or the in-memory client in tests, and want one retry rule for all of them.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-sqs-transport`, a connection as in [Connect to Amazon SQS](01-connect-to-sqs.md).
- A dead-letter queue per work queue, of the same kind (standard for standard, FIFO for FIFO).
- For `'transport'` mode, extra IAM actions: `sqs:SendMessage` on the consumed queue and on the dead-letter queue; on a FIFO queue also `sqs:ChangeMessageVisibility` and `sqs:GetQueueAttributes`. See [IAM actions](../03-consuming-messages.md#iam-actions).

## Pick a mode

| | `'redrive'` (default) | `'transport'` |
| --- | --- | --- |
| Delay before a retry | the visibility timeout, the same every time | the route's `backoff` (fixed or exponential), or exponential from the connection's `retryDelay` |
| How many attempts | the queue's `maxReceiveCount` (job tracking also stops a job after `RetryCount + 1` runs) | the route's `maxRetries`, or the job's `RetryCount` |
| Who moves it to the DLQ | the SQS redrive policy, set on the queue | the transport, to the route's `deadLetterChannel` or the connection's `defaultQueueDeadLetterChannel` |
| What the dead letter carries | the body as it was | the body plus `x-error`, `x-retry-count` and `x-original-destination` attributes |
| `NonRetryableError`, `PermanentJobFailure` | left; job tracking marks the job `dead`, and the next delivery is deleted without running | dead-lettered at once |
| A failed event | redelivered, as a job | dropped, unless the route says `onEventFailure: 'retry'` |

## Steps

### The transport retries (`retryMode: 'transport'`)

1. Set `options.retryMode: 'transport'` on the connection, and `defaultQueueDeadLetterChannel` to a catch-all dead-letter queue URL.
2. On each route, set `maxRetries`, `backoff` and, when the message has its own dead-letter queue, `deadLetterChannel`.
3. Throw from the handler for a failure worth retrying. Throw `PermanentJobFailure` (or `NonRetryableError` from `@spinajs/durable`) for one that is not.
4. Keep a redrive policy on the queue as a safety net, with a `maxReceiveCount` above `maxRetries + 1`.

```ts sample
import '@spinajs/queue-sqs-transport';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Job, PermanentJobFailure, QueueJob, QueueService } from '@spinajs/queue';

const SQS = 'https://sqs.eu-central-1.amazonaws.com/123456789012';

// config/queue.ts
export const config = {
  queue: {
    default: 'sqs',
    routing: {
      SyncInvoiceJob: {
        channel: `${SQS}/invoice-sync`,
        maxRetries: 5,
        backoff: { kind: 'exponential', delayMs: 10_000, maxDelayMs: 600_000 },
        deadLetterChannel: `${SQS}/invoice-sync-dlq`,
      },
    },
    connections: [
      {
        service: 'SqsQueueClient',
        name: 'sqs',
        defaultQueueDeadLetterChannel: `${SQS}/dead-letters`,
        options: { region: 'eu-central-1', retryMode: 'transport', visibilityTimeout: 120 },
      },
    ],
  },
};

@Job()
export class SyncInvoiceJob extends QueueJob {
  public InvoiceId: number;
  public Country: string;

  public async execute() {
    if (this.Country.length !== 2) {
      throw new PermanentJobFailure('invalid-country', `invoice ${this.InvoiceId} has country ${this.Country}`);
    }
    // a timeout of the accounting API throws from here and is retried after 10 s, 20 s, 40 s, ...
    return { synced: this.InvoiceId };
  }
}

export async function startInvoiceWorker() {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(SyncInvoiceJob);
}
```

### SQS retries (`retryMode: 'redrive'`, the default)

1. Create the work queue with a redrive policy: `deadLetterTargetArn` is the dead-letter queue, `maxReceiveCount` the number of receives before SQS moves the message there. The [setup script](01-connect-to-sqs.md#steps) shows one.
2. Set `options.visibilityTimeout`: it is both the longest time one attempt may take and the pause before the next one.
3. Throw from the handler. The transport leaves the message; SQS shows it again when the visibility timeout ends.

```ts
connections: [
  {
    service: 'SqsQueueClient',
    name: 'sqs',
    // a failed attempt is retried 5 minutes after it was received
    options: { region: 'eu-central-1', visibilityTimeout: 300 },
  },
],
```

## How it works

In `'transport'` mode a failed message goes through `decideDelivery()` of `@spinajs/queue`, the rule every transport that executes the [delivery decision](../../queue/11-delivery-contract.md) shares, and the transport carries the result out on SQS:

```mermaid
flowchart LR
  Fail[handler throws] --> D{decideDelivery}
  D -->|retry, standard queue| Copy[send a copy with DelaySeconds, delete the original]
  D -->|retry, FIFO queue| Vis[ChangeMessageVisibility by the backoff]
  D -->|dead-letter| DLQ[send the body to the DLQ with x-error, delete the original]
  D -->|drop| Del[delete, log a warning]
```

- **Standard queue.** A retry is a new copy with `x-retry-count` one higher and `DelaySeconds = min(ceil(delayMs / 1000), 900)`. A longer backoff also carries `x-spinajs-not-before`; a consumer that gets it early sends it again with the time left.
- **FIFO queue.** A copy would lose its place in the group, so the attempt is the receive count and a retry extends the visibility, up to 11 hours. At `consume()` the transport reads the queue's redrive policy and throws `InvalidArgument` when `maxReceiveCount <= maxRetries + 1`: AWS would dead-letter the message, without headers, before the transport does.
- **At least once.** A retry and a dead letter are a send and then a delete. A failed send deletes nothing; a failed delete leaves two copies.

In `'redrive'` mode the transport only logs `Handler failed for <Name>` and leaves the message. SQS counts the receives, and job tracking marks the job `dead` after `RetryCount + 1` runs; later copies are deleted without running.

The full table, with `RedeliverLater` and crashes: [Retry modes](../03-consuming-messages.md#retry-modes).

## Variations

- **Both modes in one app.** The mode belongs to a connection. Add a second `SqsQueueClient` connection with the other mode and route message types to it with `{ connection: 'sqs-retry', channel }`.
- **Fixed backoff.** `backoff: { kind: 'fixed', delayMs: 30_000 }` waits 30 s before every retry. Without `backoff` the delay is exponential from the connection's `retryDelay` (default `0`, retry at once).
- **Retry failed events too.** Route the event with `onEventFailure: 'retry'` and `maxRetries`; by default `'transport'` mode deletes a failed event with a warning.
- **One alert when a job gives up.** Override `onFailed(err, ctx)` on the job and act on `ctx.isFinal`, as in [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md).
- **Inspect a dead letter.** Its attributes carry `x-error` (the reason), `x-retry-count` and `x-original-destination` (the queue it failed on). The body is the message as it was received.

## Pitfalls

- **In `'redrive'` mode a small `maxReceiveCount` cuts retries short.** Keep it above the job's `RetryCount + 1`, and at 2 or more: event deduplication's `RedeliverLater` also uses a receive.
- **In `'transport'` mode without a dead-letter URL** a message that gives up is deleted with a warning. Always set `defaultQueueDeadLetterChannel`.
- **A missing `sqs:SendMessage` on the dead-letter queue** fails the dead letter; the original is not deleted, and the handler runs again after every visibility timeout until a redrive policy or the retention period ends it.
- **A job's own `RetryCount` above a FIFO queue's `maxReceiveCount`** is capped to `maxReceiveCount - 2` retries, with an error in the log, so the transport still dead-letters it with headers.
- **An `options.retryMode` other than `'redrive'` or `'transport'`** fails the connection at boot with `InvalidConfiguration`.
- **"Start DLQ redrive" in the AWS console** moves a dead letter back with its `x-retry-count`: on a standard queue in `'transport'` mode it gets one attempt before it is dead-lettered again.

## See also

- [Consuming messages](../03-consuming-messages.md#retry-modes)
- [Delivery contract](../../queue/11-delivery-contract.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [Keep each order's messages in order with a FIFO queue](02-keep-messages-in-order-with-fifo.md)
- [Failure handling in transport mode](../04-extending-the-sqs-client.md#failure-handling-in-transport-mode)
