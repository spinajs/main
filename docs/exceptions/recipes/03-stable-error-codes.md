# Give API clients stable error codes

Throw a `CodedHttpException` when the client must branch on a machine-readable code and the status differs per code. Narrow the codes to a union once per app, so a typo does not compile, and attach typed `details` the client acts on.

## When to use

- A public API documents its error codes (`card.declined`, `plan.downgrade_blocked`) and clients switch on them.
- One area of the app refuses with several statuses (402, 409, 422) and you want a single exception type for all of them.
- A package without an HTTP layer must still choose the status: `CodedHttpException` lives in `@spinajs/exceptions`, so the package does not depend on `@spinajs/http`.

## What you need

- Packages: `@spinajs/exceptions`; `@spinajs/http` answers it (its `CodedHttpExceptionResponse` is mapped to `CodedHttpException` when the package loads).

## Steps

1. Declare the code union and one subclass that narrows `CodedHttpException` to it.
2. Throw it with `(status, code, message?, details?, inner?)`.
3. Where a domain or library error must become a coded one for one controller, convert it with `@OnError`.

```ts sample
import { CodedHttpException } from '@spinajs/exceptions';
import { BaseController, BasePath, OnError, Ok, Param, Post } from '@spinajs/http';

export type BillingErrorCode = 'card.declined' | 'plan.downgrade_blocked' | 'plan.unknown';

export class BillingError<TDetails = unknown> extends CodedHttpException<BillingErrorCode, TDetails> {}

// Thrown by a third-party payment SDK.
class CardDeclinedError extends Error {
  constructor(public readonly declineCode: string) {
    super(`card declined: ${declineCode}`);
  }
}

interface Plan {
  name: string;
  seats: number;
}

const plans = new Map<string, Plan>([
  ['team', { name: 'team', seats: 10 }],
  ['solo', { name: 'solo', seats: 1 }],
]);

export class BillingService {
  public changePlan(seatsInUse: number, planName: string): Plan {
    const plan = plans.get(planName);
    if (!plan) {
      throw new BillingError(404, 'plan.unknown', `plan ${planName} does not exist`);
    }
    if (seatsInUse > plan.seats) {
      throw new BillingError(409, 'plan.downgrade_blocked', `remove ${seatsInUse - plan.seats} seats first`, {
        seatsInUse,
        seatsAllowed: plan.seats,
      });
    }
    return plan;
  }

  public charge(amount: number): void {
    if (amount > 1000) {
      throw new CardDeclinedError('insufficient_funds');
    }
  }
}

@BasePath('billing')
@OnError(CardDeclinedError, (err) => new BillingError(402, 'card.declined', 'the card was declined', { reason: err.declineCode }, err))
export class BillingController extends BaseController {
  protected Billing = new BillingService();

  @Post('plan/:name')
  public changePlan(@Param() name: string) {
    return new Ok(this.Billing.changePlan(4, name));
  }

  @Post('charge/:amount')
  public charge(@Param() amount: number) {
    this.Billing.charge(amount);
    return new Ok({ charged: amount });
  }
}
```

`POST /billing/plan/solo` answers 409:

```json
{
  "type": "about:blank",
  "title": "Billing Error",
  "status": 409,
  "detail": "remove 3 seats first",
  "instance": "/billing/plan/:name",
  "code": "plan.downgrade_blocked",
  "details": { "seatsInUse": 4, "seatsAllowed": 1 }
}
```

## How it works

- The constructor checks `status`: an integer from 400 to 599. `message` defaults to `code`. `details` is set only when given.
- `status`, `code` and `details` are own enumerable fields; `inner` and `cause` are not, so the SDK error passed as `inner` stays on the server.
- `@spinajs/http` maps `CodedHttpException` by name, and the class chain walk makes every subclass (`BillingError`) answer the same way.
- `CodedHttpExceptionResponse` answers with the exception's `status`, always as JSON (no `Accept` negotiation), and never with a `stack`.
- An `@OnError` handler that returns an `Error` replaces the original error; the error map answers the new one.

See [Exception classes](../01-exception-classes.md#codedhttpexception) and [Coded errors](../../http/11-error-handling.md#coded-errors).

## Variations

- **Type the details per code.** `new BillingError<{ retryAt: string }>(402, 'card.declined', undefined, { retryAt })` checks the shape of `details` at the throw site.
- **Use it in-process.** A caller in the same process branches on the code: `if (err instanceof BillingError && err.code === 'plan.unknown') { ... }`.
- **Answer at once from a handler.** An `@OnError` handler can return `new CodedHttpExceptionResponse(exception)` to skip the later handlers and the error map.
- **Shipped subclass.** `UploadError` of `@spinajs/upload` is a `CodedHttpException`; see [`@spinajs/upload`](../../upload/README.md).

## Pitfalls

- **A status outside 400-599 throws `UnexpectedServerError`** from the constructor, which answers 500. A wrong status is a server bug, not a client error.
- **`details` must survive `JSON.stringify`.** A cycle or a `BigInt` makes the coded answer fail, and a fallback answers 500 instead.
- **Do not put secrets in `details`.** It is always sent, in production too.
- **Keep the code stable and the message free.** Clients must not parse `detail`; change wording without changing the code.

## See also

- [Coded errors](../../http/11-error-handling.md#coded-errors)
- [Route error handlers](../../http/11-error-handling.md#route-error-handlers)
- [Name your failures with domain exceptions](02-domain-exceptions.md)
