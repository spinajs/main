# HTTP error mapping

`@spinajs/http` turns a thrown exception into an HTTP response by looking up the exception's class name in the `__http_error_map__` DI map. `@HandleException` fills that map. Use it to give your own exception a status, or to change the status of a shipped one.

The mapping code lives in `@spinajs/http`; this page covers it from the exception side. `@spinajs/exceptions` itself registers nothing.

## How it works

1. **Registration, at import time.** `@HandleException(ResourceNotFound)` on a `Response` subclass calls `DI.register(NotFound).asMapValue('__http_error_map__', 'ResourceNotFound')`. The DI root container keeps one `Map<string, Constructor<Response>>` under that string token; `Map.set` means the last registration for a name wins.
2. **Handler setup.** `__handle_error__()` ends the chain of every route, and `HttpServer.start()` mounts it as the global error answer, whose reply `ErrorHandlerMiddleware.reply(error, req)` builds. Each reads the map once with `DI.get('__http_error_map__')`, together with the [configuration](#configuration) below.
3. **A request fails.** A controller, route argument or middleware throws or calls `next(err)`. `NotFoundMiddleware.reply(req)` returns `new ResourceNotFound(...)` for an unmatched route, which goes to the global error answer.
4. **Body-parser failures and malformed paths.** An invalid JSON body answers 400 with the fixed message `request body is not valid JSON`. A `verify` hook failure keeps its mapped answer when the thrown class is mapped; otherwise it answers 400 with `request body was refused`. These two fixed answers use the response mapped for `BadRequest`. Any other refusal of a shipped body parser, `http.bodyLimits` or a parser in `http.middlewares` becomes a mapped exception before it reaches the handler: `EntityTooLargeException` (413), `UnsupportedMediaTypeException` (415) or `BadRequest` with the parser's message. `MalformedPathMiddleware` answers a path with malformed percent-encoding (`/files/%ZZ`) with `BadRequest('request path is not valid percent-encoding')`. See [Error handling](../http/11-error-handling.md#how-it-works).
5. **Error body.** Otherwise the handler builds a problem document (`application/problem+json`): `type`, `title`, `status`, `detail` (the message), `instance`, and `code` or `errors` when the exception has them. Other fields of the exception are dropped unless listed in `http.errors.includeFields` or in the class's `problemFields`. `stack` is added only when `http.errors.includeStack` is true outside production. In production an error answered by `ServerError` (step 7, or mapped to it) gets `detail: 'Internal server error'`, no `code` and none of the exception's fields instead. It logs a `401` or `404` answer at `debug`, any other `4xx` at `warn` and the rest at `error`, in every environment.
6. **Lookup.** `__resolve_error_response__(map, err)` walks from `err.constructor` up the prototype chain and returns the response class of the first name found in the map.
7. **No match.** The handler logs a warning (`Error type X dont have assigned http response`) and uses `ServerError` (500).
8. **Answer.** It runs `new ResponseClass(errorBody).execute(req, res)`. The response renders JSON, or its pug `_template` for an HTML client, with its `_errorCode` as the status.
9. **Last resort.** If `execute()` throws, the handler logs at `fatal`, sets 500, and sends `http.FatalTemplate` (with `{ticket}` replaced by a random 7-character id) to HTML clients or the JSON error body to the rest.

```mermaid
sequenceDiagram
  participant C as Controller
  participant E as __handle_error__
  participant M as __http_error_map__
  participant R as Response class
  C->>E: throw new InvoiceLocked(...)
  E->>E: body = toProblem(err, status, options)
  E->>M: has('InvoiceLocked')?
  M-->>E: no
  E->>M: has('Forbidden')?
  M-->>E: ForbiddenResponse
  E->>R: new ForbiddenResponse(body).execute(req, res)
  R-->>C: 403 + JSON body
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@HandleException(exception)` (from `@spinajs/http`) | Class: a `Response` subclass | `exception`: one exception class or an array of them | For each class, sets `__http_error_map__[exception.name] = target`. Runs when the decorated class is defined. |

`@HandleException` is a plain function. Calling `HandleException(Cls)(ResponseClass)` registers a mapping for a response class you do not own.

## Configuration

These `@spinajs/http` keys change the error answer. The handler reads them once, when the server starts.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `configuration.isProduction` | `boolean` | from `APP_ENV`, else `NODE_ENV` | `true`, `false` | `true` leaves `stack` out of the error body, and answers a 500 from `ServerError` with `detail: 'Internal server error'` and none of the exception's fields. |
| `http.errors.includeStack` | `boolean` | `false` | `true`, `false` | Adds the exception's `stack` to the error body outside production. |
| `http.errors.includeFields` | `string[]` | `[]` | own enumerable field names | Copies these fields of every exception that has them into the error body. Prefer a static `problemFields` on the class. |
| `http.AcceptHeaders` | `HttpAcceptHeaders` flags | `1 \| 2` (`JSON \| HTML`) | `HttpAcceptHeaders.JSON` (1), `HttpAcceptHeaders.HTML` (2), or both | When it includes `HTML`, an HTML client gets `http.FatalTemplate` in the last-resort case. |
| `http.FatalTemplate` | `string` | built-in "HTTP 500" page with a ticket number | HTML with an optional `{ticket}` placeholder | Page sent when rendering the mapped response itself fails. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Exception-to-response map | String token `'__http_error_map__'`; one `Map<string, Constructor<Response>>` among the root container's values, filled by `asMapValue`. `@spinajs/http` exports it as the typed token `HTTP_ERROR_MAP` | Entries registered by `@spinajs/http` (table below) | Entries from other packages, for example `OrmNotFoundException` from `@spinajs/orm-http` | Add an entry with `@HandleException` on your `Response` subclass; override one by registering the same name again after `@spinajs/http` has loaded. |
| Error response class | Map value: the constructor, created per error with `new` | `ServerError` for unmapped errors | `BadRequestResponse`, `Unauthorized`, `ForbiddenResponse`, `NotFound`, `Conflict`, `EntityTooLarge`, `UnsupportedMediaType`, `ValidationError`, `NotAcceptable`, `CodedHttpExceptionResponse` | Subclass `Response` or `BadRequestResponse`; set `_errorCode` and `_template`; override `execute()` for headers. |

### Default entries

| Exception name | Response class | Status |
| --- | --- | --- |
| `InvalidArgument`, `BadRequest`, `JsonValidationFailed` | `BadRequestResponse` | 400 |
| `ValidationFailed` (`@spinajs/validation`) | `ValidationError` | 400 |
| `AuthenticationFailed` | `Unauthorized` | 401 |
| `Forbidden` | `ForbiddenResponse` | 403 |
| `ResourceNotFound` | `NotFound` | 404 |
| `ExpectedResponseUnacceptable` | `NotAcceptable` | 406 |
| `ResourceDuplicated`, `ConcurrencyConflict` | `Conflict` | 409 |
| `EntityTooLargeException` (`@spinajs/http`), `LimitExceeded` | `EntityTooLarge` | 413 |
| `UnsupportedMediaTypeException` (`@spinajs/http`) | `UnsupportedMediaType` | 415 |
| `MethodNotImplemented`, `IOFail`, `UnexpectedServerError` | `ServerError` | 500 |
| `CodedHttpException` | `CodedHttpExceptionResponse` | the exception's `status`; the body is a problem document with `code` and `details?` ([Coded errors](../http/11-error-handling.md#coded-errors)) |

`Exception`, `ConnectionNotFound`, `NotSupported`, `InvalidOption` and `InvalidOperation` have no entry: they answer 500 through the fallback.

### Error response: custom implementation

Write your own response class when an exception needs a status no shipped response has, or extra headers. For 429 extend the shipped `TooManyRequests`, which sets `Retry-After`; see [Map an exception to a status of its own](recipes/04-custom-http-status.md). Otherwise extend `BadRequestResponse` (or `Response`), set `_errorCode` and `_template`, and decorate it with `@HandleException`. The decorator runs when the module is imported, so import the module before `HttpServer.start()`.

`responseData` holds the problem document, so a field that `execute()` reads must be in the exception's static `problemFields` or in `http.errors.includeFields`.

```ts sample
import { Exception } from '@spinajs/exceptions';
import { BadRequestResponse, HandleException, HTTP_STATUS_CODE } from '@spinajs/http';
import type { Request, Response } from 'express';

export class ExportQueueFull extends Exception {
  static readonly problemFields = ['retryAfterSeconds'];

  constructor(public readonly retryAfterSeconds: number) {
    super(`export queue is full, retry in ${retryAfterSeconds}s`);
  }
}

@HandleException(ExportQueueFull)
export class ExportQueueFullResponse extends BadRequestResponse<{ retryAfterSeconds?: number }> {
  protected _errorCode = HTTP_STATUS_CODE.SERVICE_UNAVAILABLE;
  protected _template = 'serverError.pug';

  public async execute(req: Request, res: Response) {
    const data = await this.responseData;
    if (data?.retryAfterSeconds) {
      res.set('Retry-After', String(data.retryAfterSeconds));
    }
    return super.execute(req, res);
  }
}

const queue: number[] = [];

export function startExport(userId: number): void {
  if (queue.length >= 10) {
    // 503, Retry-After: 60, body { type, title, status, detail, instance, retryAfterSeconds }
    throw new ExportQueueFull(60);
  }
  queue.push(userId);
}
```

### Override a shipped mapping

The map is keyed by name and `Map.set` replaces, so a later registration for the same name wins. Register after `@spinajs/http` is imported; an ES `import` from `@spinajs/http` guarantees that.

```ts sample
import { Forbidden, InvalidOperation } from '@spinajs/exceptions';
import { Conflict, HandleException, NotFound } from '@spinajs/http';

// 404 instead of 403, so a caller cannot tell a hidden resource from a missing one
HandleException(Forbidden)(NotFound);

// 409 instead of the unmapped 500, for every InvalidOperation and its subclasses
HandleException(InvalidOperation)(Conflict);
```

## Important behaviour

- Lookup is by class **name**. Two classes with the same name share one entry, and a minifier that renames classes breaks the lookup.
- The most specific mapped class wins: an exact entry for `InvoiceLocked` beats the inherited `Forbidden` entry.
- Only the problem members and the fields listed in `http.errors.includeFields` or in the exception class's `problemFields` go into the response body; other fields of the exception are dropped. A production 500 from `ServerError` drops the listed fields too: its body has `detail: 'Internal server error'` and no field of the exception. Outside production `stack` is added when `http.errors.includeStack` is true.
- The map is a [value](../di/09-values-and-value-maps.md) of the DI root container. `DI.clearCache()` keeps it; `DI.clearRegistry()` and `DI.clear()` drop it, and nothing re-runs the import-time registrations, so every error then answers 500.
- The handler holds the map instance it read at start. Entries added later to that same map still apply.
- The mapped response gets only the error body; the handler passes no `IResponseOptions`. Set headers by overriding `execute()`.

## Best practices

- Prefer extending a mapped exception ([Domain exceptions](02-domain-exceptions.md)) over adding a map entry; add an entry only for a status no base class gives.
- Keep `@HandleException` classes in a module your app imports at startup, next to the exceptions they map.
- In tests, do not call `DI.clear()` or `DI.clearRegistry()`, or the map is gone for the rest of the run. Take a `DI.snapshot()` and `DI.restore()` it.

## Patterns and antipatterns

```ts
// Don't: map in a response class whose module nothing imports; the decorator never runs and the error answers 500
// src/responses/export-queue.ts (never imported)
@HandleException(ExportQueueFull)
export class ExportQueueFullResponse extends BadRequestResponse {}

// Do: import the module from the app entry before the server starts
import './responses/export-queue.js';
```

```ts
// Don't: catch in every controller to pick a status by hand
try {
  return new Ok(await invoices.edit(id, data));
} catch (err) {
  if (err instanceof InvoiceLocked) return new ForbiddenResponse({ message: err.message });
  throw err;
}

// Do: let the exception propagate; the error map answers 403
return new Ok(await invoices.edit(id, data));
```

## Examples

### Answer 503 while a dependency is down

```ts sample
import { Exception } from '@spinajs/exceptions';
import { BadRequestResponse, HandleException } from '@spinajs/http';

export class SearchIndexUnavailable extends Exception {
  constructor() {
    super('search is temporarily unavailable');
  }
}

@HandleException(SearchIndexUnavailable)
export class ServiceUnavailableResponse extends BadRequestResponse {
  protected _errorCode = 503;
  protected _template = 'serverError.pug';
}

export async function search(query: string, indexUp: () => Promise<boolean>): Promise<string[]> {
  if (!(await indexUp())) {
    throw new SearchIndexUnavailable();
  }
  return [query];
}
```

## Related

- [Exception classes](01-exception-classes.md): the shipped classes and the status each one gets.
- [Domain exceptions](02-domain-exceptions.md): inherit a mapping instead of adding one.
- [`@spinajs/http`](../http/README.md): the error handler, `Response` classes and `HttpServer`.
- [`@spinajs/di`](../di/README.md): `asMapValue` and the value map it fills.
