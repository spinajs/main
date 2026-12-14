# Retry failed jobs and dead-letter the rest

A job that fails because a remote API timed out should run again after a pause; a job that fails because the card expired should stop at once. Set a retry count and a backoff per message type, throw `NonRetryableError` for failures a retry cannot fix, and send what is left to a dead-letter channel where someone can look at it.

## When to use

- A job calls something that fails now and then: a payment gateway, a mail server, a partner API.
- Some failures are final and must not be retried: invalid input, a refused permission, an expired card.
- Someone must be told when a job gives up for good, once, not on every attempt.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/durable` (for `NonRetryableError`), and a transport that executes the [delivery decision](../11-delivery-contract.md): STOMP, AMQP ([Retry and dead-letter](../../queue-amqp-transport/04-retry-and-dead-letter.md)), SQS with `retryMode: 'transport'`, or `MemoryQueueClient` in deferred mode in tests.
- Job tracking set up, as in [Run a background job](01-run-a-background-job.md#what-you-need).

## Steps

1. Route the job with its retry policy: `maxRetries`, `backoff` and `deadLetterChannel`. A `RetryCount` set at emit wins over `maxRetries`.
2. Throw from `execute()` for a failure worth retrying. Throw `NonRetryableError` (or `PermanentJobFailure` from `@spinajs/queue`) for one that is not: the job is marked `dead` on its first failure.
3. Override `onFailed(err, ctx)` and act only when `ctx.isFinal` is `true`: one alert per job.
4. Read the job row (`Status: 'dead'`, `LastError`, `Attempt`) or the dead-letter channel to see what gave up.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { NonRetryableError } from '@spinajs/durable';
import { IJobFailureContext, Job, QueueJob } from '@spinajs/queue';

// config/queue.ts
export const config = {
  queue: {
    routing: {
      ChargeCard: {
        channel: '/queue/payments',
        maxRetries: 5,
        backoff: { kind: 'exponential', delayMs: 2000, maxDelayMs: 60_000 },
        deadLetterChannel: '/queue/payments.dlq',
      },
    },
  },
};

export class CardExpired extends NonRetryableError {}

@Injectable()
export class PaymentGateway {
  public async charge(cardToken: string, cents: number): Promise<{ id: string; expired: boolean }> {
    return { id: `ch_${cardToken}_${cents}`, expired: false };
  }

  public async alertFinance(text: string) {
    console.error(text);
  }
}

@Job()
export class ChargeCard extends QueueJob {
  @Autoinject()
  protected Gateway: PaymentGateway;

  public OrderId: number;
  public CardToken: string;
  public Cents: number;

  public async execute() {
    // a network error or a 503 throws from here and is retried with backoff
    const charge = await this.Gateway.charge(this.CardToken, this.Cents);
    if (charge.expired) {
      throw new CardExpired(`card of order ${this.OrderId} expired`);
    }
    return { chargeId: charge.id };
  }

  public async onFailed(err: unknown, ctx: IJobFailureContext) {
    if (ctx.isFinal) {
      await this.Gateway.alertFinance(`Order ${this.OrderId}: charge gave up after ${ctx.attempt}/${ctx.maxAttempts} attempts: ${String(err)}`);
    }
  }
}

export async function chargeOrder(orderId: number, cardToken: string, cents: number) {
  return ChargeCard.emit({ OrderId: orderId, CardToken: cardToken, Cents: cents });
}
```

## How it works

Two parts work together on each failure:

1. **The consumer records it.** `Attempt` goes up by one and `LastError` gets the message. The row becomes `dead` when the attempts are used up (`MaxAttempts` is `maxRetries + 1`) or the error is non-retryable, `retrying` otherwise. `onFailed()` runs, then the error goes back to the transport.
2. **The transport acts on it.** It calls `decideDelivery()`: retry after `backoff` (here 2 s, 4 s, 8 s, ... capped at 60 s), or dead-letter to `/queue/payments.dlq` with the headers `x-error` and `x-retry-count` (STOMP also adds `x-original-destination`).

```mermaid
flowchart LR
  Fail[execute throws] --> Kind{NonRetryableError or PermanentJobFailure}
  Kind -->|yes| Dead[row dead, dead-letter now]
  Kind -->|no| Left{attempts left}
  Left -->|yes| Retry[row retrying, redeliver after backoff]
  Left -->|no| Dead2[row dead, dead-letter]
```

The decision table and every header: [Delivery contract](../11-delivery-contract.md). The row's statuses: [Job tracking](../03-job-tracking.md#how-it-works).

## Variations

- **Per-emit retry count.** `ChargeCard.emit({ ..., RetryCount: 0 })` runs a one-off charge once, whatever the route says.
- **Fixed backoff.** `backoff: { kind: 'fixed', delayMs: 5000 }` waits 5 s before every retry. Without `backoff`, the delay is exponential from the connection's `retryDelay`.
- **One dead-letter channel per connection.** Set `defaultQueueDeadLetterChannel` on the connection; a route's `deadLetterChannel` overrides it.
- **Retry events too.** A failed event handler is dropped by default. Route it with `onEventFailure: 'retry'` and `maxRetries`: it is retried into the failing subscription only and dead-lettered after the last retry.

  ```ts
  routing: {
    InvoicePaid: { channel: '/topic/invoices', onEventFailure: 'retry', maxRetries: 3, backoff: { kind: 'fixed', delayMs: 5000 } },
  }
  ```

## Pitfalls

- **`onFailed()` runs on every failed attempt.** Check `ctx.isFinal`, or the alert fires once per retry. Its own errors are logged and swallowed.
- **`MaxAttempts` is fixed when the worker first receives the job.** Changing `maxRetries` later does not change jobs already in flight.
- **Without a dead-letter channel** the decision names no channel, and what happens to the message is up to the transport. Give every job connection a `defaultQueueDeadLetterChannel`.
- **A retried copy of a `dead` job is not run again** (with `queue.deduplicate` on, the default). On a transport that does not yet execute the decision (SQS in its default `'redrive'` mode retries a `NonRetryableError`), the copy finds the row `dead` and is acked without running, so it never reaches the dead-letter channel. Read the job row instead.
- **An invalid `backoff` or `onEventFailure` fails `consume()`** with `InvalidArgument`, and the configuration schema refuses it at boot.

## See also

- [Delivery contract](../11-delivery-contract.md)
- [Job tracking](../03-job-tracking.md)
- [Connections and routing](../02-connections-and-routing.md#configuration)
- [Run a background job and track its progress](01-run-a-background-job.md)
