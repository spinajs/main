# Map an exception to an HTTP status of its own

When no shipped class has the status you need (429, 503, 402), map your exception to a response class with `@HandleException` from `@spinajs/http`. The same call changes the status of a class you did not write.

## When to use

- A quota or rate rule must answer 429 with a `Retry-After` header.
- A dependency outage must answer 503, not 500.
- A shipped exception answers a status that does not fit your API, and you want another one for it or for one of its subclasses.

## What you need

- Packages: `@spinajs/exceptions`, `@spinajs/http`.
- The module with the mapping must be imported before the HTTP server starts. `@HandleException` registers when the decorated class is defined, so a module nothing imports maps nothing.

## Steps

1. Declare the exception. List the fields the response needs in `static problemFields`, so they reach the problem body.
2. Pick a response class with the status: a shipped one (`TooManyRequests`, `Conflict`, `NotFound`, ...) or your own subclass of `Response` or `BadRequestResponse` with `_errorCode` and `_template`.
3. Decorate the response class with `@HandleException(YourException)`, or call `HandleException(YourException)(ResponseClass)` for a response class you do not own.
4. Import the module from your app entry.

```ts sample
import { Exception } from '@spinajs/exceptions';
import { BadRequestResponse, HandleException, HTTP_STATUS_CODE, ProblemDetails, TooManyRequests } from '@spinajs/http';

export class ExportQuotaExceeded extends Exception {
  static readonly problemFields = ['retryAfterSeconds'];

  constructor(public readonly retryAfterSeconds: number) {
    super(`export quota exceeded, retry in ${retryAfterSeconds}s`);
  }
}

// The error handler builds the response with the problem body only, so the header is read from it.
@HandleException(ExportQuotaExceeded)
export class ExportQuotaResponse extends TooManyRequests<ProblemDetails> {
  constructor(problem: ProblemDetails) {
    super(problem, { retryAfterSeconds: Number(problem.retryAfterSeconds) });
  }
}

export class SearchIndexUnavailable extends Exception {}
export class MailRelayUnavailable extends Exception {}

@HandleException([SearchIndexUnavailable, MailRelayUnavailable])
export class ServiceUnavailableResponse extends BadRequestResponse {
  protected _errorCode = HTTP_STATUS_CODE.SERVICE_UNAVAILABLE;
  protected _template = 'serverError.pug';
}

const exportsToday = new Map<number, number>();

export function startExport(userId: number): void {
  const used = exportsToday.get(userId) ?? 0;
  if (used >= 10) {
    // 429, Retry-After: 3600, body { type, title, status, detail, instance, retryAfterSeconds }
    throw new ExportQuotaExceeded(3600);
  }
  exportsToday.set(userId, used + 1);
}
```

## How it works

- `@HandleException(Cls)` calls `DI.register(target).asMapValue('__http_error_map__', Cls.name)`: one `Map` of class name to response class, in the DI registry. A later registration for the same name replaces the earlier one.
- On an error, the handler walks from the exception's class up its chain and takes the first mapped name. An exact entry beats an inherited one.
- It builds the problem body, then runs `new ResponseClass(problem)`. The response gets no options, so headers come from the body (as above) or from the response class itself.
- `TooManyRequests` turns its `retryAfterSeconds` option into `Retry-After`, rounded up; a value that is not a finite number adds no header.

See [HTTP error mapping](../03-http-error-mapping.md) and [Error handling](../../http/11-error-handling.md).

## Variations

- **Remap one subclass, keep the base.** An exact entry for a subclass leaves the base class mapping alone:

  ```ts sample
  import { InvalidOperation } from '@spinajs/exceptions';
  import { Conflict, HandleException } from '@spinajs/http';

  // InvalidOperation itself stays unmapped (500); only this rule answers 409.
  export class OrderAlreadyShipped extends InvalidOperation {}

  HandleException(OrderAlreadyShipped)(Conflict);
  ```

- **Change a shipped mapping.** `HandleException(Forbidden)(NotFound)` makes every `Forbidden` answer 404, so a caller cannot tell a hidden resource from a missing one. It applies to every package that throws `Forbidden`. Register it in a module that imports `@spinajs/http`, which guarantees the shipped entry is set first.
- **A fixed header.** Set it in the response constructor with `this.setHeader('Retry-After', '30')`.
- **One route only.** To answer one route differently without changing the global map, use `@OnError`; see [Route error handlers](../../http/11-error-handling.md#route-error-handlers).

## Pitfalls

- **A module that is never imported registers nothing.** The exception then answers 500 and logs that its type has no assigned response.
- **Prefer a subclass over a mapping.** When a shipped class already has the right status, `class InvoiceLocked extends Forbidden {}` needs no mapping at all; see [Name your failures with domain exceptions](02-domain-exceptions.md).
- **Two classes with one name share one entry.** Mapping your `Timeout` also maps every other package's `Timeout`.
- **A subclass of `ServerError` counts as a server error.** In production its body has a generic `detail` and no `code`. Extend `BadRequestResponse` or `Response` for a 5xx that should keep its message, as `ServiceUnavailableResponse` does above.

## See also

- [HTTP error mapping](../03-http-error-mapping.md)
- [Responses](../../http/10-responses.md)
- [Throw an exception that answers the right HTTP status](01-throw-the-right-exception.md)
