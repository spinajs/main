# Return consistent API errors

Give every failure of your API the same shape and a status that matches its cause, without HTTP codes in your services and without `try`/`catch` in your actions. Errors answer as RFC 9457 problem documents (`application/problem+json`); clients that branch on errors get a stable `code`.

## When to use

- Services must refuse things (not found, not allowed, conflict) and the HTTP layer should pick the status.
- A client (a mobile app, a partner) needs a machine-readable error code and data to act on.
- A library throws its own errors and you want them answered as yours.

## What you need

- Packages: `@spinajs/http`, `@spinajs/exceptions`
- A controller to throw from; see [Build a validated JSON API](01-build-a-json-api.md).

## Steps

1. Model each refusal as a subclass of a mapped exception. The error handler walks the prototype chain to the first mapped class, so `OrderNotFound extends ResourceNotFound` answers 404 with no registration. Static `problemType` and `problemFields` add a type URL and chosen fields to the body.

```ts sample
import { Forbidden, ResourceNotFound } from '@spinajs/exceptions';

/** 404 */
export class OrderNotFound extends ResourceNotFound {
  public static problemFields = ['orderId'];

  constructor(public readonly orderId: number) {
    super(`order ${orderId} not found`);
  }
}

/** 403, with a documented problem type */
export class OrderAlreadyShipped extends Forbidden {
  public static problemType = 'https://errors.example.com/order-shipped';
  public static problemFields = ['orderId', 'shippedAt'];

  constructor(
    public readonly orderId: number,
    public readonly shippedAt: string,
  ) {
    super(`order ${orderId} was shipped on ${shippedAt} and cannot change`);
  }
}
```

   A `PATCH /orders/7` that throws `OrderAlreadyShipped` answers:

```json
{
  "type": "https://errors.example.com/order-shipped",
  "title": "Order Already Shipped",
  "status": 403,
  "detail": "order 7 was shipped on 2026-11-30 and cannot change",
  "instance": "/orders/:id",
  "orderId": 7,
  "shippedAt": "2026-11-30"
}
```

2. For clients that branch on errors, subclass `CodedHttpException` once with the union of your codes. It carries its own status, a stable `code` and optional `details`, and every subclass answers the same way.

```ts sample
import { BaseController, BasePath, Body, CodedHttpException, Ok, Param, Post } from '@spinajs/http';

type ApiErrorCode = 'cart.empty' | 'stock.insufficient' | 'payment.unavailable';

/** Every coded refusal of the API; a code outside ApiErrorCode does not compile. */
export class ApiException<TDetails = unknown> extends CodedHttpException<ApiErrorCode, TDetails> {}

interface CheckoutBody {
  items: Array<{ sku: string; quantity: number }>;
}

const STOCK: Record<string, number> = { 'LMP-1': 2 };

@BasePath('carts')
export class CheckoutController extends BaseController {
  /** POST /carts/12/checkout */
  @Post(':id/checkout')
  public checkout(@Param() id: number, @Body() body: CheckoutBody) {
    if (body.items.length === 0) {
      throw new ApiException(422, 'cart.empty', 'The cart has no items');
    }
    const missing = body.items.filter((item) => (STOCK[item.sku] ?? 0) < item.quantity).map((item) => item.sku);
    if (missing.length > 0) {
      throw new ApiException(409, 'stock.insufficient', 'Some items are out of stock', { skus: missing });
    }
    return new Ok({ cart: id, status: 'paid' });
  }
}
```

   The out-of-stock answer, always JSON, never with a stack:

```json
{ "type": "about:blank", "title": "Api Exception", "status": 409, "detail": "Some items are out of stock", "instance": "/carts/:id/checkout", "code": "stock.insufficient", "details": { "skus": ["LMP-1"] } }
```

3. Translate errors you do not own at the controller with `@OnError`. A handler that returns an `Error` replaces the error; the error map then answers the new one.

```ts sample
import { BaseController, BasePath, CodedHttpException, OnError, Ok, Param, Post } from '@spinajs/http';

type ApiErrorCode = 'payment.unavailable' | 'payment.declined';
export class ApiException extends CodedHttpException<ApiErrorCode> {}

/** Thrown by a payment SDK. */
class GatewayTimeout extends Error {}
class CardDeclined extends Error {}

@BasePath('payments')
@OnError(GatewayTimeout, () => new ApiException(503, 'payment.unavailable', 'The payment provider does not answer, try again'))
@OnError(CardDeclined, (err) => new ApiException(402, 'payment.declined', err.message))
export class PaymentsController extends BaseController {
  @Post(':order/pay')
  public async pay(@Param() order: number) {
    if (order % 2 === 0) {
      throw new CardDeclined('the card was declined');
    }
    return new Ok({ order, paid: true });
  }
}
```

4. Decide how much an unexpected error tells. `configuration.isProduction` is `true` when the app runs in the `prod` [environment](../../configuration/02-environments.md); then the `detail` of a 500 is `Internal server error` and no stack is ever sent. Turn stacks on for local debugging in a config file of the app:

```ts title="src/config/http.local.ts"
// the .local suffix loads it only in the local environment
export default {
  http: {
    errors: {
      includeStack: true, // ignored while configuration.isProduction is true
    },
  },
};
```

## How it works

- Every error of a route (a policy, a middleware, an argument, the action) goes first through the route's and controller's `@OnError` handlers, then the app-wide `http.errors.handlers`, then the error map.
- The error map is a DI map from exception class **name** to a `Response` class. The handler takes the first name on the error's prototype chain; nothing found answers 500 and logs a warning.
- The body is built from the error: `title` from the class name, `detail` from the message, `code` when a framework exception has one, and only the fields listed in `problemFields` (or `http.errors.includeFields`). `instance` is the route's path as declared, so no id or token of the request gets into it.

Full detail, the default map and the `ErrorContext` of a handler: [Error handling](../11-error-handling.md) and [HTTP error mapping](../../exceptions/03-http-error-mapping.md).

## Variations

- **A status no shipped response has.** Write a `Response` subclass with `_errorCode` and map exceptions to it with `@HandleException`; one class can take an array of exceptions:

```ts sample
import { Exception } from '@spinajs/exceptions';
import { HandleException, IResponseOptions, Response } from '@spinajs/http';

export class SearchIndexUnavailable extends Exception {}
export class MailRelayUnavailable extends Exception {}

@HandleException([SearchIndexUnavailable, MailRelayUnavailable])
export class Unavailable<T = any> extends Response<T> {
  protected _errorCode = 503;
  protected _template = 'serverError.pug';

  constructor(data: T, options?: IResponseOptions) {
    super(data, { ...options, Headers: [...(options?.Headers ?? []), { Name: 'Retry-After', Value: '30' }] });
  }
}
```

- **One route answers differently.** `@OnError` on a method applies to that route only. With `{ stages: ['arguments'] }` it sees only conversion and validation errors, for example to answer a bad login body with the same 401 as a wrong password ([Route error handlers](../11-error-handling.md#route-error-handlers)).
- **Observe without changing.** A handler that returns nothing lets the error go on: use it for metrics or an audit line.
- **App-wide handlers.** Extend `ErrorHandlerService` and list it in `http.errors.handlers` ([App-wide handlers](../11-error-handling.md#app-wide-handlers)).
- **Hide internals of unexpected errors.** In an `@OnError(Error, ...)` handler, `answeredAsServerError(err)` tells whether the error would answer the generic 500 with its own message.
- **An error built on the spot.** `withProblemFields(new Forbidden('quota exceeded'), { limit: 100 })` adds fields to one error without a subclass.

## Pitfalls

- A plain `Error` or a `TypeError` answers 500. Throw a mapped exception, or translate it with `@OnError`.
- The map is keyed by class **name**: two exception classes with the same name share one status.
- `http.errors.includeFields` copies a field from **every** exception that has it. Prefer `problemFields` on the class, and never list fields that hold secrets, SQL or tokens.
- `details` of a `CodedHttpException` goes through `JSON.stringify`: no cycles, no `BigInt`, or the answer falls back to a 500.
- `DI.clearRegistry()` in a test suite drops the error map, and every error then answers 500. Unregister only the types you registered.

## See also

- [Error handling](../11-error-handling.md)
- [Responses](../10-responses.md)
- [Exception classes](../../exceptions/01-exception-classes.md)
- [Build a validated JSON API](01-build-a-json-api.md)
