# Process each webhook delivery once

A payment provider calls your webhook at least once per event: it retries on a timeout or a non-2xx answer, and sometimes two deliveries of one event arrive together. The event id is in the body, not in an `Idempotency-Key` header, so `@Idempotent()` does not fit. Call `IdempotencyService.run()` in the action with the event id as the key, and add a fingerprint so a different payload under a known id is refused.

## When to use

- A sender identifies its messages itself (a webhook event id, a partner's transfer reference, a file name in an import folder) and redelivers them.
- Two deliveries may overlap, and the slower one must neither book the event again nor be lost.
- The key arrives somewhere other than the `Idempotency-Key` header, so the [`@Idempotent()` route decorator](../../http/26-idempotency.md) cannot read it.

## What you need

- Packages: `@spinajs/idempotency`, `@spinajs/http`, `@spinajs/validation`
- The app entry imports `@spinajs/idempotency` before the boot, as in [Run an operation once per key](01-run-an-operation-once.md#what-you-need).

## Steps

1. Validate the body and check the provider's signature first. Nothing may claim an event id before you know the sender.

2. Run the booking under the event id. `fingerprintOf()` hashes the fields that define the event; a repeat with other values under the same id throws `IdempotencyKeyReuse`.

3. Store an acknowledgement only. The provider needs a 2xx for a repeat, not the booking itself.

4. Answer a delivery that overlaps a running one with 409 and `Retry-After`: the provider retries it, and the retry gets the stored acknowledgement.

```ts sample
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Body, Conflict, Ok, Post, retryAfterHeader } from '@spinajs/http';
import { IdempotencyInFlight, IdempotencyKeyReuse, IdempotencyService, fingerprintOf } from '@spinajs/idempotency';
import { Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 255 },
    type: { type: 'string', enum: ['payment.succeeded'] },
    attempt: { type: 'integer', minimum: 1 },
    data: {
      type: 'object',
      properties: {
        paymentId: { type: 'string', minLength: 1 },
        cents: { type: 'integer' },
      },
      required: ['paymentId', 'cents'],
    },
  },
  required: ['id', 'type', 'data'],
})
export class PaymentEvent {
  public id: string;
  public type: string;
  /** Grows with every delivery of the same event, so it stays out of the fingerprint. */
  public attempt?: number;
  public data: { paymentId: string; cents: number };

  constructor(data: Partial<PaymentEvent>) {
    Object.assign(this, data);
  }
}

export abstract class PaymentLedger {
  public abstract book(paymentId: string, cents: number): Promise<void>;
}

@BasePath('webhooks')
export class PaymentWebhooksController extends BaseController {
  @Autoinject(IdempotencyService)
  protected Idempotency: IdempotencyService;

  @Autoinject(PaymentLedger)
  protected Ledger: PaymentLedger;

  /** POST /webhooks/payments */
  @Post('payments')
  public async payment(@Body() event: PaymentEvent) {
    try {
      const outcome = await this.Idempotency.run(
        { namespace: 'webhooks:payments' },
        event.id,
        () => this.Ledger.book(event.data.paymentId, event.data.cents),
        {
          fingerprint: fingerprintOf(JSON.stringify([event.type, event.data.paymentId, event.data.cents])),
          ttl: '7d',
          toReply: () => ({ kind: 'ack', body: null }),
          fromReply: () => undefined,
        },
      );
      return new Ok({ received: event.id, replayed: outcome.replayed });
    } catch (err) {
      if (err instanceof IdempotencyInFlight) {
        return new Conflict({ error: 'delivery in progress' }, { Headers: [retryAfterHeader(err.retryAfterMs / 1000)] });
      }
      if (err instanceof IdempotencyKeyReuse) {
        return new Conflict({ error: `event ${event.id} was delivered before with another payload` });
      }
      throw err;
    }
  }
}
```

## How it works

| Delivery | Answer |
| --- | --- |
| First | The ledger books the payment, an `ack` reply is kept for `7d`, 200 `{ replayed: false }` |
| Repeat after the booking | 200 `{ replayed: true }`; the ledger is not called |
| Repeat while the first still books | `IdempotencyInFlight`: 409 with `Retry-After` set to the time left on the first delivery's lease |
| Same id, other type, payment or amount | `IdempotencyKeyReuse`: 409, while the first runs and after it |
| The ledger threw | The key is released and the error goes on to the route's error handling: the provider's retry books again |

`fingerprintOf(data)` is the sha256 hex of a string or bytes. The store keeps it beside the claim, so a mismatch is caught even while the first delivery still runs. See [Keys and fingerprints](../README.md#keys-and-fingerprints).

## Variations

- **Queue the work instead of doing it in the request.** Keep the webhook fast: inside the function, send a queue event that carries the event id as its `MessageId`, and store the `ack`. The queue's event deduplication then covers the handler: [Handle each event once](../../queue/recipes/06-handle-each-event-once.md).
- **One key space per sender.** Several providers can use the same event id format. Give each its own namespace (`webhooks:payments:acme-pay`), or put the provider in `parts`.

## Pitfalls

- **Verify the signature before `run()`.** An unsigned caller that knows the format could claim a real event's id first; the real delivery would then be replayed or refused, and never booked.
- **Leave delivery metadata out of the fingerprint.** A field that changes on every retry (an attempt counter, a send time) makes each retry an `IdempotencyKeyReuse`. Hash only the fields that define the event.
- **A scope without `principal` is shared by every caller of the route.** That is right for a provider's event ids, which are unique across the provider. It is wrong for keys that a client chooses itself: scope those by user, as `@Idempotent()` does.
- **The `ttl` must outlast the provider's retry window.** A redelivery after the reply expired books the event again.

## See also

- [Run an operation once per key](01-run-an-operation-once.md)
- [Make a create route safe to retry](../../http/recipes/07-make-create-safe-to-retry.md): the header-driven variant
- [Idempotency-Key](../../http/26-idempotency.md)
- [`@spinajs/idempotency`](../README.md)
