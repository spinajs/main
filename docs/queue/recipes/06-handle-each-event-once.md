# Handle each event once

Brokers deliver at least once: a consumer that dies before its ack, a broker failover or the outbox relay can hand the same event to a subscription twice. Turn on event deduplication, and a named subscription runs its handler once per `MessageId`; a repeat is acked without running it.

## When to use

- An event handler has an effect that must not repeat: booking a payment in a ledger, sending a receipt, granting credits.
- Events come through the [outbox](05-emit-with-your-transaction.md), which publishes at least once.
- You cannot make the handler idempotent by itself, or you do not want every handler to carry its own "seen" table.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/idempotency` (imported in the app entry before the boot, so its model and `__idempotency` migration are registered before the ORM resolves).
- `db.Aliases.idempotency` pointing at the database that holds `__idempotency` (default `default`).
- A transport that redelivers a failed event: SQS, STOMP with `options.virtualTopics`, AMQP ([Event retries](../../queue-amqp-transport/04-retry-and-dead-letter.md#event-retries)), or `MemoryQueueClient` with `options.deferred` in tests.

## Steps

1. Turn it on with `queue.deduplicateEvents: true`. `queue.deduplicateTtl` sets how long a handled `MessageId` is remembered (`'7d'` by default).
2. Consume the event with a `subscriptionId`. The record of handled events is kept per subscription, so a ledger and a mailer each handle every event once.
3. Optionally, give the event a `MessageId` built from business data. A second emit of the same fact then carries the same id and is suppressed too, within the TTL.
4. Delete expired records on a schedule: install `@spinajs/idempotency-scheduler`, or call `IdempotencyService.sweep()` yourself.

```ts sample
import '@spinajs/idempotency';
import { DI } from '@spinajs/di';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';

// config/queue.ts
export const config = {
  db: { Aliases: { idempotency: 'default' } },
  queue: { deduplicateEvents: true, deduplicateTtl: '7d' },
};

@Event()
export class PaymentCaptured extends QueueEvent {
  public PaymentId: string;
  public Cents: number;
}

export async function announceCapture(paymentId: string, cents: number) {
  // the same payment always carries the same MessageId, so a repeated announce is a duplicate
  await PaymentCaptured.emit({ PaymentId: paymentId, Cents: cents, MessageId: `payment-captured:${paymentId}` });
}

export async function startLedger(book: (paymentId: string, cents: number) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<PaymentCaptured>(PaymentCaptured, (event) => book(event.PaymentId, event.Cents), 'ledger');
}

export async function startReceipts(send: (paymentId: string) => Promise<void>) {
  const queue = await DI.resolve(QueueService);
  await queue.consume<PaymentCaptured>(PaymentCaptured, (event) => send(event.PaymentId), 'receipts');
}
```

## How it works

Each delivery to a named subscription claims the key `MessageId` in the namespace `queue:<subscriptionId>`:

| Delivery | What happens |
| --- | --- |
| First | The handler runs, the reply is stored, the transport acks |
| Repeat after success | Acked without running the handler, for `deduplicateTtl` |
| Handler failed | The key is released; the transport retries as usual, and the retry runs the handler |
| Copy arrives while another consumer runs it | Throws `RedeliverLater`: never acked, redelivered after the holder's lease |
| The claim fails (database down) | The handler does not run; redelivered after 1 s, then 2 s, 4 s and so on up to 64 s while the store is down, or after the visibility timeout on SQS in `redrive` mode |

The guarantee is at least once with duplicates suppressed. The handler can still run twice if the consumer dies after its work is committed and before the reply is stored, or if a duplicate arrives after the TTL. Every case and transport detail: [Event deduplication](../12-event-deduplication.md).

## Variations

- **Jobs need nothing of this.** A job is deduplicated by its `JobId` row as soon as it finished (`queue.deduplicate`, on by default).
- **Turn both off.** `queue.deduplicate: false` turns job and event deduplication off together.
- **An effect that must never repeat.** Key the handler's own write on `MessageId`, for example a unique column, in the same transaction as the effect. The handler reads it as `event.MessageId`.

## Pitfalls

- **A subscription without `subscriptionId` is never deduplicated**, and neither is an event without a `MessageId` or a repeating one (`ScheduleCron`, `SchedulePeriod`, `ScheduleRepeat`), whose repeats share one `MessageId`.
- **`consume()` checks the setup**, not the first delivery: it throws `InvalidOperation` when `@spinajs/idempotency` is missing, was imported after the ORM resolved, or a connection of the event cannot redeliver.
- **A deterministic `MessageId` must stay unique per fact.** Two different payments with one id would be one event for every subscription.
- **The table grows** by events per day × deduplicated subscriptions × TTL in days, until a sweep deletes expired rows.

## See also

- [Event deduplication](../12-event-deduplication.md)
- [Message ids and headers](../13-message-ids-and-headers.md)
- [`@spinajs/idempotency`](../../idempotency/README.md)
- [Send a message only when your transaction commits](05-emit-with-your-transaction.md)
