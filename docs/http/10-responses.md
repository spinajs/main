# Responses

An action returns a `Response` object; the framework turns it into the HTTP answer. Most response classes pick the format from the request's `Accept` header (JSON, HTML from a pug template, XML or text) and set their own status code. `Json` and `Xml` always answer in one format; `FileResponse` sends a file as a download or inline, with byte ranges; `ZipResponse` and `JsonFileResponse` send a download; `TemplateResponse` renders a page; `BufferResponse` sends bytes from memory; `Redirect` redirects. `SseResponse` keeps the connection open and sends events; see [Server-sent events](30-server-sent-events.md).

## How it works

1. The action returns a `Response`, or a `Promise` of one. The action handler stores it in `res.locals.response`.
2. The response handler (`__handle_response__`, the step after the action) sends it through the reply pipeline: the route middlewares' `onAfter` hooks run first and may replace the `Response` or its `data` ([Route middlewares](14-route-middlewares.md#hooks)), then it calls `response.execute(req, res)`.
   - Nothing stored (the action returned `undefined` or `null`): it raises `ResourceNotFound`, answered as 404, unless the action already sent the headers itself.
3. `Response.execute()` awaits the data (`prepareResponse()`: a `Promise` is awaited; an array of promises is awaited with `Promise.all`).
4. It calls `httpResponse(data, this._template, { ...options, StatusCode: this.statusCode })`, which returns a function `(req, res) => void`; the response handler calls it.
5. A thrown error or rejected promise goes to the [error handler](11-error-handling.md).

### Content negotiation

`httpResponse(model, template, options)`:

1. Offers the formats enabled in `http.AcceptHeaders`, in this order: `json`, `html`, `xml`. JSON comes first so `*/*` or a missing `Accept` gets JSON.
2. Picks the best with `req.accepts(offered)`, which honours the client's order and `q` values.
3. **HTML**: downloads `template` from the `__fs_http_response_templates__` provider and renders it with `Templates` (pug), the data as the model. A missing template or a render error renders `serverError.pug` with status 500. When that fails too, or `serverError.pug` itself is missing, it answers 500 with `http.FatalTemplate` and a random 7-character ticket, or with plain text naming the ticket when `http.FatalTemplate` is empty. It logs one `error` line on the `http` logger with the ticket. The templates reach `lib/views` through the root `copy-static` step or the package's own `npm run build` (its `copy` script); a build that skips both, such as a bare `tsc -b`, has none.
4. **JSON**:
   - status 400 or above: runs the error [data transformer](12-data-transformers.md) named in `x-error-transform` (default `default-http-error-transform`);
   - an `x-data-transform` header: runs that data transformer;
   - otherwise `res.json(data)`.
   - a [problem document](11-error-handling.md#problem-bodies) gets `Content-Type: application/problem+json`, unless the reply has a `Content-Type` already.
5. **XML**: serializes with `fast-xml-parser`'s `XMLBuilder`; arrays and scalars are wrapped in `<response>`.
6. None of those, but the client accepts `text/plain`: sends `JSON.stringify(data)` labelled `application/json`, so the content type matches the body.
7. Otherwise: 406 with `{ error: { message: 'Not Acceptable', code: 406 } }` in JSON. An error reply goes through the same steps, so a client that accepts none of these formats gets 406 in place of a 400 or 403.

CSV, XLSX and other table formats are offered only by a route with `@ExportRequest()`; see [Exports through `Accept`](#exports-through-accept).

Every format applies `options.Headers` and `options.Coockies` (see [Cookies](20-cookies.md)) before writing the body.

## Response classes

| Class | Status | Template | Mapped exceptions (thrown → this response) | Notes |
| --- | --- | --- | --- | --- |
| `Ok` | 200 | `ok.pug` | | |
| `PagedOk` | 200 | `ok.pug` | | Extends `Ok`: `new PagedOk(rows, page, options?)`. The rows as an array, the paging data in headers. See [List replies](#list-replies). |
| `CursorOk` | 200 | `ok.pug` | | Extends `Ok`: `new CursorOk(rows, cursor, options?)`. The same for a cursor-paged list. |
| `ExportResponse` | 200 or `options.StatusCode` | none | | `new ExportResponse(rows, columns, exported, filename, options?)`. Every row as a CSV, XLSX or other table file. See [Exports through `Accept`](#exports-through-accept). |
| `Created` | 201 | `created.pug` | | |
| `NoContent` | 204 | `noContent.pug` | | Pass `null`: `new NoContent(null)`. |
| `BadRequestResponse` | 400 | `badRequest.pug` | `InvalidArgument`, `BadRequest`, `JsonValidationFailed` | |
| `ValidationError` | 400 | `validationError.pug` | `ValidationFailed` (`@spinajs/validation`) | |
| `Unauthorized` | 401 | `unauthorized.pug` | `AuthenticationFailed` | |
| `ForbiddenResponse` | 403 | `forbidden.pug` | `Forbidden` | |
| `NotFound` | 404 | `notFound.pug` | `ResourceNotFound` | |
| `NotAllowed` | 405 | `not-allowed.pug` | | |
| `NotAcceptable` | 406 | `not-acceptable.pug` | `ExpectedResponseUnacceptable` | |
| `Conflict` | 409 | `conflict.pug` | `ResourceDuplicated`, `ConcurrencyConflict` | |
| `EntityTooLarge` | 413 | `entityTooLarge.pug` | `EntityTooLargeException`, `LimitExceeded` (`@spinajs/exceptions`) | Every `LimitExceeded` an action lets through answers 413, on any route. |
| `UnsupportedMediaType` | 415 | `unsupported-media-type.pug` | `UnsupportedMediaTypeException` | Thrown by `@RequestStream()` when a parser took the body, and for a body parser's 415 refusal, such as an unsupported charset. |
| `TooManyRequests` | 429 | `too-many-requests.pug` | | Options (`ITooManyRequestsOptions`) also take `retryAfterSeconds`, sent as `Retry-After` (rounded up, see `retryAfterHeader` in [Header and cookie helpers](22-header-and-cookie-helpers.md)) when it is a finite number. |
| `ServerError` | 500 | `serverError.pug` | `MethodNotImplemented`, `IOFail`, `UnexpectedServerError`, and every unmapped error | |
| `ServiceUnavailable` | 503 | `service-unavailable.pug` | | Extends `Ok`: an action declared `Promise<Ok<T>>` may return it with the same body, such as a readiness report. |
| `CodedHttpExceptionResponse` | the exception's `status` | none | `CodedHttpException` (defined in `@spinajs/exceptions`, re-exported by `@spinajs/http`) | Always a JSON [problem document](11-error-handling.md#problem-bodies) with `code` and, when set, `details`. Never a stack. See [Coded errors](11-error-handling.md#coded-errors). |
| `Json` | 200 or `options.StatusCode` | none | | Always JSON. |
| `RawJsonResponse` | the given status | none | | `new RawJsonResponse(status, data, options?)`. The JSON body exactly as given: no negotiation, no data transformer, no cookies. The CSRF, same-origin and rate limit guards refuse with it. |
| `Xml` | 200 or `options.StatusCode` | none | | Always XML. Third argument: `XMLBuilder` options. |
| `TemplateResponse` | 200 or `options.StatusCode` | the given file | | Renders `file` from the `__fs_http_templates__` provider, or `{ template, provider }` (`ITemplateResponseOptions`) from another provider. Throws `IOFail` when the provider is missing. A client whose `Accept` excludes HTML gets 400 `invalid request content type`. |
| `FileResponse` | 200, 206, 304, 412 or 416 | none | | Sends a file from a provider (default `local`) as an attachment or inline. See [File responses](#file-responses). |
| `BufferResponse` | 200 or `options.StatusCode` | none | | `new BufferResponse(bytes, mimeType, options?)`. Sends a `Buffer` or `Uint8Array`, such as a rendered PNG, always with the given `Content-Type`. The bytes are not copied, so do not change them afterwards. Anything else, or an empty mime type, throws `InvalidArgument`. |
| `SseResponse` | 200 | none | | `new SseResponse(handler, options?)`. See [Server-sent events](30-server-sent-events.md). |
| `ZipResponse` | 200 | none | | Zips a file from a provider and sends the archive; the archive is deleted afterwards. It is written to the `fs-temp` provider when that is on local disk, otherwise the file's own provider decides where it goes. |
| `JsonFileResponse` | 200 or `options.StatusCode` | none | | `Json` sent as an attachment named `filename`: `new JsonFileResponse(data, filename, options?)`. Sent whole, without byte ranges. |
| `Redirect` | 302 or the given status | none | | `new Redirect(url, status?, responseOptions?)`. |
| `NotModified` | 304 | none | | No body; sends only its `Headers`. For a middleware that answers a conditional request itself; see [ETag and 304](#etag-and-304). |

The classes with a data argument take `(data, options?: IResponseOptions)`. The Notes column shows the ones that differ; `FileResponse` and `ZipResponse` take `(fileOptions, options?)`, `TemplateResponse` takes `(file, model, options?)`, and `NotModified` takes `({ Headers }?)`.

`IResponseOptions`:

| Field | Type | Meaning |
| --- | --- | --- |
| `StatusCode` | `HTTP_STATUS_CODE` | Overrides the class status. The enum has every standard 2xx, 3xx, 4xx and 5xx code except 418 (unused) and 510 (obsoleted), and the deprecated or unused 305 and 306, eg. `UNPROCESSABLE_CONTENT` 422 or `GONE` 410, so a number literal such as `422` also type-checks. |
| `Headers` | `IResponseHeader[]`: `{ Name, Value }` | Response headers. An array as `Value` sends one header line per item. A header replaces one of the same name that a middleware set on `res`, except `Vary`: its fields are joined to those already there, such as the `Origin` of [CORS](16-cors.md), each once and in one line. |
| `Coockies` | `{ Name, Value, Options }[]`, `Options` is the `CookieOptions` of Express | Cookies; note the spelling. `Options.signed: true` signs with `http.cookie.secret`. |

`IFileResponseOptions` (`FileResponse`, `ZipResponse`):

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `path` | `string` | | Path inside the provider. |
| `filename` | `string` | last segment of `path` (`ZipResponse`: with `.zip` added) | Name sent as `Content-Disposition: <disposition>; filename*=UTF-8''...`. An inline `FileResponse` without one sends a bare `Content-Disposition: inline`. |
| `provider` | `string` | `'local'` | File provider name. |
| `mimeType` | `string` | from the file extension (`FileResponse`), `application/zip` (`ZipResponse`) | `Content-Type`. |
| `deleteAfterDownload` | `boolean` | `false` | `FileResponse` removes the source file after any answer, a 206 or 304 too. |
| `disposition` | `'attachment' \| 'inline'` | `'attachment'` | `FileResponse` only; the options type of `ZipResponse` leaves it out. `inline` lets the browser display the file and adds `X-Content-Type-Options: nosniff`. |
| `headers` | `Record<string, string \| number \| readonly string[]>` | | `FileResponse` only; the options type of `ZipResponse` leaves it out. Headers of the file answer (200, 206, 304, HEAD), such as `Cache-Control` or `Content-Security-Policy`. An error answer never carries them. |

## File responses

`FileResponse` checks the file on its provider, then sends it with Express' `res.sendFile` (the `send` module). For a remote provider it downloads a temporary copy and deletes it after sending; a local file is sent in place and kept, also through a wrapping provider such as `fsReadOnly`, `fsTemp` or `fsTenant`.

1. `getFs(provider)`: a provider name that is not configured throws `ResolveException` (500).
2. `provider.exists(path)`: `false` throws `ResourceNotFound` (404).
3. `provider.download(path)`: the local path of the file.
4. A `Range: bytes=-N` with `N` at least the file size becomes `bytes=0-`, the whole file (RFC 9110 §14.1.2), and `Range: bytes=-` is dropped. `send` would answer both with 416. Only these exact spellings are rewritten, sent once and at most 64 characters long, with `N` of 1 to 15 digits (leading zeros count as digits). Any other `Range` (spaces or tabs inside, `BYTES=`, a list, more digits, a repeated header) reaches `send` as the client sent it, and range-parser alone judges it.
5. `IResponseOptions.Headers` and `Coockies` are set. They stay on every answer made from here on, a 416 or 500 too.
6. `res.sendFile` finds the file, then sets the file headers: `X-Content-Type-Options: nosniff` (inline), then `headers`, then `Content-Type` from `mimeType`, then `Content-Disposition`. A later one wins over an earlier one with the same name, and over a value a middleware or step 5 set.
7. `send` adds `Accept-Ranges: bytes`, a weak `ETag` (`W/"<size>-<mtime>"`), `Last-Modified`, `Cache-Control: public, max-age=0` when no `Cache-Control` is set, and `Content-Type` from the extension when none is set (text types with `charset=utf-8`; unknown extensions `application/octet-stream`).
8. It answers the request as in the table below. A failure before the body starts puts the headers back as they were before step 6: it removes those steps 6 and 7 added, and gives back a value they replaced, such as a middleware's `Cache-Control`.

| Request | Answer |
| --- | --- |
| No `Range` | 200 with the whole file. |
| `Range: bytes=0-1023`, `bytes=1024-`, `bytes=-500` | 206 with `Content-Range: bytes <first>-<last>/<size>` and that part only. A last byte past the end is cut to the end. |
| `bytes=-N` with `N` at least the file size | 206 with the whole file, `Content-Range: bytes 0-<size - 1>/<size>`. With a space or tab inside (`bytes= -1000`), or `N` longer than 15 digits, 416 as range-parser answers it. |
| `bytes=-` | 200 with the whole file. |
| Several ranges | One 206 when they overlap or touch (`bytes=0-9,10-19`); otherwise 200 with the whole file. Unusable ranges in the list are dropped (`bytes=0-1,abc` answers `0-1`). |
| A `Range` in another unit (`items=0-9`) | 200 with the whole file. |
| A `bytes=` range with no usable part: reversed (`bytes=5-2`), malformed (`bytes=abc`), `bytes=-0`, or starting past the end | 416 with `Content-Range: bytes */<size>` and no body. |
| `If-Range` with an ETag or a date, and `Range` | 206 when it matches the current `ETag`, or is not older than `Last-Modified`; else 200 with the whole file. `send` matches the ETag by its text, so the weak `ETag` it sends matches too, although RFC 9110 asks for a strong one. |
| `If-None-Match` or `If-Modified-Since` that matches | 304 with no body. A request with `Cache-Control: no-cache` gets the whole file instead. |
| `If-Match` or `If-Unmodified-Since` that fails | 412 with no body. |
| `HEAD` | The headers of the `GET` answer (200 or 206), no body. |
| The file is gone when it is sent, or `path` is a directory | `ResourceNotFound` (404), without the file headers. |
| Any other failure before the body, such as a read error (`EACCES`, `EMFILE`) | `IOFail` (500). The body carries none of the fields of the fs error (`path`, `syscall`, `errno`); the error is its `inner`. |
| The client hangs up | Nothing more is sent; the action does not fail. |
| A read error after the headers went out | The connection is closed and a warning is logged on the `http` logger. |

### Serve viewer tiles inline

```ts sample
import { BaseController, BasePath, FileResponse, Get, Param } from '@spinajs/http';

const TILE_HEADERS = {
  // no-transform keeps the compression middleware off, so a 206 carries the bytes on disk.
  'Cache-Control': 'private, no-transform',
  // Tiles come from parsers fed untrusted files: an SVG opened on its own runs no script.
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
};

@BasePath('plans')
export class PlanTilesController extends BaseController {
  /** GET /plans/42/tiles/floor-1.svg, Range requests included. */
  @Get(':plan/tiles/:tile')
  public tile(@Param() plan: string, @Param() tile: string) {
    return new FileResponse({
      provider: 'plan-tiles',
      path: `${plan}/${tile}`,
      filename: tile,
      disposition: 'inline',
      headers: TILE_HEADERS,
    });
  }
}
```

## ETag and 304

`http.etag` decides the `ETag` Express puts on the replies it sends. With every value, an `ETag` a middleware set on `res` before the reply is sent is kept.

| `http.etag` | Replies sent with `res.send` (JSON, text, XML, HTML, an idempotent replay) | `FileResponse`, `ZipResponse` | `http.Static` entries |
| --- | --- | --- | --- |
| `'express'` (default) | Express's own setting: a weak `W/"<length>-<hash>"` | the weak `W/"<size>-<mtime>"` of `send` | serve-static's own: on unless the entry sets `Options.etag: false` |
| `'weak'` | the same weak `ETag`, set explicitly | the same | the same |
| `'strong'` | a strong `"<length>-<hash>"` | still weak: `send` has no strong form | the same |
| `false` | none | none; `Last-Modified` stays | none, unless the entry sets `Options.etag: true` |

A GET or HEAD request whose `If-None-Match` names the reply's `ETag` gets 304 with no body: Express checks it in `res.send`, `send` for files and static files. An idempotent replay sends the `ETag` of the first answer, or a new one by the same setting when a hook changed the body.

A middleware that knows the version of what a route returns can validate the request itself. `etagMatches(req.headers['if-none-match'], etag)` compares as RFC 9110 asks (weakly; `*` matches anything), and `new NotModified({ Headers: [...] })` answers 304 before the action runs. Like Express's own check, `etagMatches` splits `If-None-Match` at every comma, also one inside a quoted tag, so a tag that contains a comma never matches and the request gets the full reply. A `*` anywhere in the list matches, and a request with `Cache-Control: no-cache` is answered 304 as well; check that header yourself if such a request must get the full reply. Set the `ETag` on `res` when the route does run: Express then computes none of its own. `CacheControl` adds its headers to the 304 when it is entered before the validator; declare it on the controller.

```ts sample
import { BaseController, BasePath, CacheControl, etagMatches, Get, Middleware, NotModified, Ok, RouteMiddleware } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';

const CATALOG_VERSION = '"catalog-7"';

class CatalogVersion extends RouteMiddleware {
  public onBefore({ req, res }: IMiddlewareContext): NotModified | undefined {
    if (etagMatches(req.headers['if-none-match'], CATALOG_VERSION)) {
      return new NotModified({ Headers: [{ Name: 'ETag', Value: CATALOG_VERSION }] });
    }
    res.setHeader('ETag', CATALOG_VERSION);
    return undefined;
  }
}

@BasePath('catalog')
@Middleware(CacheControl, 60, { vary: ['Accept-Language'] })
export class CatalogController extends BaseController {
  @Get()
  @Middleware(CatalogVersion)
  public list() {
    return new Ok([]);
  }
}
```

## List replies

A list route answers its rows as a plain JSON array and its paging data in response headers. Return `PagedOk` for a list paged by offset or page number, `CursorOk` for one paged by a cursor. Both answer 200, and the page is always asked for in the query, never with a `Range` header.

| Header | `PagedOk` | `CursorOk` |
| --- | --- | --- |
| `X-Total-Count` | `total`: the rows the list matches before paging | only when `total` is given |
| `Content-Range` | `items <first>-<last>/<total>`, counted from 0, such as `items 50-99/1234`. A page without rows, past the end or of an empty list: `items */1234`, `items */0` | not sent |
| `Link` | `first`, `prev`, `next` and `last`, when `links` is given and `limit` is at least 1; only `next` when they are longer than 2048 characters together. `prev` is missing on the first page, `next` on the last one; past the end `prev` is the last page | `next`, missing when the route passes `next: null`. A route that passes a cursor for every full page links a last page that is exactly full to an empty one |
| `Vary` | `Accept` joins the fields already there | the same |

```ts sample
import { BaseController, BasePath, CursorOk, Get, offsetLinks, Paged, PagedOk, Query } from '@spinajs/http';

interface OrderRow { id: number; status: string }

const ORDERS: OrderRow[] = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, status: 'open' }));

@BasePath('orders')
export class OrdersController extends BaseController {
  /** GET /orders?offset=50&limit=50 */
  @Get('/')
  @Paged()
  public list(@Query({ type: 'integer', minimum: 0 }) offset = 0, @Query({ type: 'integer', minimum: 1, maximum: 100 }) limit = 50): PagedOk<OrderRow[]> {
    return new PagedOk(ORDERS.slice(offset, offset + limit), { total: ORDERS.length, offset, limit, links: offsetLinks() });
  }

  /** GET /orders/feed?after=50 */
  @Get('feed')
  @Paged({ by: 'cursor' })
  public feed(@Query({ type: 'integer', minimum: 0 }) after = 0): CursorOk<OrderRow[]> {
    const rows = ORDERS.filter((o) => o.id > after).slice(0, 50);
    const lastId = rows.at(-1)?.id;
    return new CursorOk(rows, { next: lastId !== undefined && lastId < ORDERS.length ? String(lastId) : null });
  }
}
```

```http
GET /orders?offset=50&limit=50

HTTP/1.1 200 OK
X-Total-Count: 120
Content-Range: items 50-99/120
Link: </orders?offset=0&limit=50>; rel="first", </orders?offset=0&limit=50>; rel="prev", </orders?offset=100&limit=50>; rel="next", </orders?offset=100&limit=50>; rel="last"
Vary: Accept
```

`links` says which query parameters address a page:

| `links` | Query it writes | For a route that reads |
| --- | --- | --- |
| `offsetLinks(offset = 'offset', limit = 'limit')` | `offset=50&limit=50` | an offset and a limit |
| `pageIndexLinks(page = 'page', size = 'pageSize', firstPage = 1)` | `page=2&pageSize=50` | a page number; pass `0` as `firstPage` when pages count from 0 |
| `jsonPageLinks(param = 'pagination')` | `pagination={"limit":50,"page":1}`, URL-encoded | the `PaginationDTO` of `@spinajs/orm-http` |
| an `IPageLinks` of your own | what its `query(offset, limit)` returns | anything else |

`CursorOk` writes the cursor into the parameter `after`. Pass `param` for another name, such as `cursor`, the name in `CursorQuery`.

- **Link targets.** A link is the path and query of the request with the page changed: `</orders?...>`. It has no host, so no `Host` or `X-Forwarded-*` value reaches it, and a client resolves it against the URL it called. Behind a proxy that strips a path prefix, the link lacks that prefix.
- **A long query gets `next` alone.** The links of `PagedOk` repeat the query up to four times, and with a long filter the response headers would pass the 4 KB that nginx reads by default, which it answers with a 502. So when the links are longer than 2048 characters together, the reply leaves out `first`, `prev` and `last`. `next` is always sent when more rows follow, in both replies, so a client can follow it to the end of the list. It finds the other pages from `X-Total-Count`.
- **Links repeat the filter values,** an e-mail address included. A proxy that logs response headers needs the same care as one that logs request addresses.
- **Credentials stay out of links.** Proxies log response headers, so a query key that contains `token`, `secret`, `password`, `signature`, `apikey` or `api_key`, in any case, is left out. A filter named like that, such as `tokenId`, is left out too, and a client that follows the link gets rows that filter no longer limits: give it another name. Only query keys are checked. The path is repeated as it is, so keep secrets out of the path of a list route.
- **`Link` of `@Deprecated`.** The deprecation link and the page links go out together.
- **Own `Vary` and `Link`.** The reply sets both, so a `Vary` or `Link` in its `IResponseOptions.Headers` is lost. Add `Vary` fields with [`CacheControl`](33-built-in-route-middlewares.md#cachecontrol-and-nostore) or `appendVary()`.
- **A `query parser` of your own.** `jsonPageLinks()` does not replace bracket keys such as `pagination[page]=0`, so a route that reads those needs an `IPageLinks` that returns the same bracket keys.
- **`@ResponseCache`** of `@spinajs/cache-http` stores `Link`, but not `X-Total-Count` and `Content-Range`: a `PagedOk` reply from the cache lacks both, so do not cache a route whose clients read them. On a route that is also `@Deprecated` with a `link`, `Link` is not stored either.
- **API documents.** [`@Paged()`](33-built-in-route-middlewares.md#paged) puts the headers into the documents of `@spinajs/http-swagger` and `@spinajs/openapi`. The reply schema comes from the type argument, so `PagedOk<OrderRow[]>` is documented as an array of `OrderRow`.
- **The manifest.** The compiler records a `@Paged()` route in `app.manifest.json` as a list whose paging data is in headers, with its row type and page parameter; see [Route pagination](../manifest/07-recorded-facts.md#route-pagination). The generated client [makes a page object](../client/calling-the-api.md#list-replies) from it. Without `@Paged()` the route is recorded as one that answers a plain array.

## Exports through `Accept`

A list route can send the same list as a file: the client asks for it with `Accept: text/csv`, on the same URL with the same filters. Add an `@ExportRequest()` argument, and return an `ExportResponse` when it has a value.

Each format is a [`TabularRenderer`](../templates/10-tabular-renderers.md) registered in the app. Without one the argument is always `undefined`.

```ts sample
import { BadRequest } from '@spinajs/exceptions';
import { BaseController, BasePath, ExportRequest, ExportResponse, Get, IExportRequest, ITabularColumn, offsetLinks, Paged, PagedOk, Query } from '@spinajs/http';

interface OrderRow { id: number; status: string }

const ORDERS: OrderRow[] = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, status: 'open' }));
const COLUMNS: ITabularColumn[] = [{ key: 'id', label: 'Order' }, { key: 'status', label: 'Status' }];

/** Stands for a query read in batches. */
async function* readOrders(): AsyncGenerator<Record<string, unknown>> {
  for (const order of ORDERS) yield { ...order };
}

@BasePath('orders')
export class OrdersController extends BaseController {
  /** GET /orders?offset=50, or every order as a file with `Accept: text/csv` */
  @Get('/')
  @Paged()
  public list(@Query({ type: 'integer', minimum: 0 }) offset = 0, @ExportRequest() exported?: IExportRequest): PagedOk<OrderRow[]> | ExportResponse {
    const total = ORDERS.length;
    if (!exported) {
      return new PagedOk(ORDERS.slice(offset, offset + 50), { total, offset, limit: 50, links: offsetLinks() });
    }
    if (total > exported.maxRows) {
      throw new BadRequest(`The export has ${total} rows, more than the ${exported.maxRows} allowed. Narrow the filter.`);
    }
    return new ExportResponse(readOrders(), COLUMNS, exported, 'orders');
  }
}
```

```http
GET /orders
Accept: text/csv, application/json;q=0.5

HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="orders.csv"
Vary: Accept
```

`@ExportRequest(options?)` takes `IExportRequestOptions`:

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `types` | `string[]` | every registered renderer | Media types the route exports |
| `maxRows` | `number` | `http.export.maxRows` | Row cap of this route |

The argument is an `IExportRequest`, `{ renderer, maxRows }`, or `undefined` when the client wants the plain reply.

- **Which type wins.** The formats of `http.AcceptHeaders` come first, then `text/plain`, then the export types, and the client's order and `q` values count. `*/*` and a missing `Accept` never export. A type that nothing offers leaves the argument `undefined`, so the plain reply answers 406.
- **The cap is yours to check.** For a list of a model, [`listReply`](../orm-http/14-exports.md) of `@spinajs/orm-http` does it. `ExportResponse` does not count rows. Count them in the handler and refuse more than `exported.maxRows`, as above, before you return the reply.
- **Accept JSON too.** An error is JSON, so a client that accepts only `text/csv` gets 406 in place of the 400, 401 or 403. Send `Accept: text/csv, application/json;q=0.5`.
- **Rows are read after the handler returned,** in the async context in which the `ExportResponse` was built: the principal and the tenant of the handler, also inside `runAs()` or `runInTenant()`. Build the reply inside the handler. One built later, outside that context, reads with the rights of that later code.
- **Field filters apply.** `@Access(..., { fields: 'filter' })` of `@spinajs/authz-http` removes the fields the caller may not read from each row before a column reads it. The column stays in the file with its heading, and its cells are empty. A `value` function gets the filtered row, as JSON has it: a hidden field is `undefined`, a date is an ISO string.
- **A middleware of your own** that changes `ctx.response.data` does not change a file: `data` of an `ExportResponse` is `null`. Call `ctx.response.mapRows((row) => ...)` when the reply is an `ExportResponse`.
- **Not inside a transaction.** A transaction that the handler opened has ended when the rows are read. Rows that change during an export can be missing or appear twice.
- **Failures.** When the first row cannot be read, the client gets the ordinary error reply. After that the connection is closed, so the client sees a failed download and not a short file.
- **A cancelled download** stops the reading and closes the iterator of `rows`, so a generator runs its `finally` block. It is not logged as an error.
- **A slow client** slows the reading down, and no timeout ends it. Read in batches and hold no connection or cursor between two rows.
- **`@Deadline`** sends no 504 once `ExportResponse` reads the first row; it only aborts the signal.
- **`HEAD`** reads every row and sends only the headers.
- **No `@ResponseCache`** of `@spinajs/cache-http` on a route that exports. A reply from that cache can lack `Vary: Accept`, and the scopes `tenant` and `shared` refuse the route at start.
- **API documents.** `@spinajs/http-swagger` documents the export types, the 406 and the 400 [by itself](../http-swagger/02-documenting-routes.md#paged-lists-and-exports); with a return type such as the union above, name the rows for it with `@returns {OrderRow[]}`. `generate:openapi` reads the rows from the union, and documents [only the types the route names](../openapi/02-how-the-manifest-maps.md#paged-lists-and-exports).
- **The file name.** `filename` has no extension; the renderer adds it. Quotes, slashes and control characters become `_`. A name with other than Latin-1 letters is also sent as `filename*`.
- **`Vary: Accept`** is on every reply from the moment the arguments are read, so a cache does not hand the JSON to a client that asked for a file. A 401 or 403 of a policy comes earlier and lacks it.

A link in a page (`<a href>`) cannot set `Accept`, so a browser downloads with `fetch()`:

```ts
const res = await fetch('/orders', { headers: { Accept: 'text/csv, application/json;q=0.5' }, credentials: 'include' });
if (!res.ok) throw new Error((await res.json()).detail);

const url = URL.createObjectURL(await res.blob());
Object.assign(document.createElement('a'), { href: url, download: 'orders.csv' }).click();
URL.revokeObjectURL(url);
```

## Paginated replies

**Deprecated for new routes: use [list replies](#list-replies).** The generated client pages through both. The types stay supported.

`@spinajs/http` exports four type-only shapes for list routes. They exist for the compiler, not for the runtime: a route that returns `Page<T>` or `CursorPage<T>` gets a `pagination` field in `app.manifest.json`, which the generated client reads.

| Type | Shape | Use |
| --- | --- | --- |
| `Page<T>` | `{ items: T[]; total: number }` | Reply of an offset-paginated route. |
| `CursorPage<T>` | `{ items: T[]; next: string \| null }` | Reply of a cursor-paginated route, or of any list that cannot count its rows. `next` is `null` on the last page. |
| `PageQuery` | `{ page?: number; pageSize?: number }` | Query of a `Page<T>` route. `page` counts from 1. |
| `CursorQuery` | `{ cursor?: string; pageSize?: number }` | Query of a `CursorPage<T>` route. |

```ts sample
import { BaseController, BasePath, Get, Ok, Query } from '@spinajs/http';
import type { CursorPage, CursorQuery, Page, PageQuery } from '@spinajs/http';

interface UserDto { id: number; name: string }
type ListQuery = { search?: string };

@BasePath('users')
export class UsersController extends BaseController {
  /** GET /users/list?query={"search":"an","page":2,"pageSize":20} */
  @Get()
  public list(@Query() query: ListQuery & PageQuery): Promise<Ok<Page<UserDto>>> {
    return Promise.resolve(new Ok({ items: [], total: query.page ?? 0 }));
  }

  @Get()
  public feed(@Query() query: CursorQuery): Promise<Ok<CursorPage<UserDto>>> {
    return Promise.resolve(new Ok({ items: [], next: query.cursor ?? null }));
  }
}
```

How the compiler reads a route:

- **The reply.** Only the `Page` and `CursorPage` declared in `@spinajs/http` count, after the wrappers (`Promise`, `Ok`, ...) are unwrapped. The compiler matches the declaration the type was instantiated from, so an alias of your own (`type UserPage = Page<UserDto>`), an interface that extends one (`interface FacetedPage<T> extends Page<T> { facets: string[] }`), `Readonly<Page<T>>` and `Page<T> & { facets: string[] }` count too, and the item type is read from `items`. A type of the same shape or name declared anywhere else, such as `teams`' `Paged<T>` or `scheduler`'s `Page<T>`, is not marked, so a reply that happens to have `items` and `total` is never taken for a page.
- **A union reply is not marked.** `Promise<Ok<Page<UserDto>> | NotFound>` describes several answers, and one reply schema cannot. The build warns with `HTTP007` (repeated by `spinajs doctor`) instead of staying silent, at each controller that serves the route: an abstract base that declares it gets no warning of its own. Return the page type itself and answer the other cases by throwing (`ResourceNotFound` becomes a 404). An optional page, `Promise<Page<UserDto> | undefined>`, is one answer and is marked; `Promise<Ok<Page<UserDto>> | undefined>` is not, because its reply schema is not derived through the wrapper. `ExportResponse` does not count as an answer: `PagedOk<OrderRow[]> | ExportResponse` is read as `PagedOk<OrderRow[]>`.
- **The page parameter.** `page` for `Page<T>`, then `cursor` and `after` for `CursorPage<T>`, looked up among the route's query arguments: a `@Query()` value argument of that name, or a property of a `@Query()` JSON object or of `@QueryField()`. The first hit is recorded.
- **The page size.** `pageSize`, then `perPage` and `limit`, looked up the same way.
- **The first page.** `page` counts from 1. When its schema starts at 0, it counts from 0: `minimum: 0` (a JSDoc `@minimum 0` on the property, or an explicit `@Query({ type: 'integer', minimum: 0 })`), or `exclusiveMinimum: -1`, which counts as the integer above it. A `$ref` on the page property is followed to the schema it names.

A route that returns a page but has no page parameter is still marked, and `spinajs doctor` warns about it with `HTTP007`: the generated client cannot page through it.

The reply schema is derived as for any other type (`Page<UserDto>` is published as `Page_UserDto`), and OpenAPI documents it the same way.

**Name clash with `@spinajs/orm-http`.** `orm-http` (and `authz-rbac` and `teams`) export their own `Page`, the *input* `{ limit, offset }`. The names are kept, because the compiler matches the declaration, not the name. A file that needs both renames one on import:

```ts
import type { Page as HttpPage } from '@spinajs/http';
import type { Page } from '@spinajs/orm-http';
```

**Moving an existing route to list replies.** Return `PagedOk` or `CursorOk` and mark the route `@Paged()` (see [List replies](#list-replies)). A route that answers a plain array keeps its body and gains the headers, so its clients keep working; one that sends `X-Total-Count` by hand switches to `PagedOk`, which sends it too. A route that answers `{ items, total }` or `{ items, next }` changes its body: that is a breaking change, and `manifest:diff` reports it. A client generated from the new manifest still returns `{ items, total }` or `{ items, next }`, [made from the headers](../client/calling-the-api.md#list-replies), so its callers stay as they are; one generated before the change reads the array as the page.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.AcceptHeaders` | `HttpAcceptHeaders` | `1 \| 2` | bit flags: `JSON` 1, `HTML` 2, `XML` 4 | Formats negotiation may pick. Add 4 to answer `Accept: application/xml` with XML. |
| `http.FatalTemplate` | `string` | built-in page | HTML with `{ticket}` | Last-resort HTML when the error page itself fails. |
| `http.etag` | `'express' \| 'weak' \| 'strong' \| false` | `'express'` | | See [ETag and 304](#etag-and-304). |
| `http.export.maxRows` | `number` | `10000` | integer, at least 1 | Most rows one export of a route with `@ExportRequest()` may hold, unless the route sets its own. The handler gets it and refuses a larger export; see [Exports through `Accept`](#exports-through-accept). |
| `fs.providers` `__fs_http_response_templates__` | provider | `<package>/lib/views/responses` | any provider | Templates for the negotiated HTML answers. Point it at your own directory to restyle them; keep every file name. |
| `fs.providers` `__fs_http_templates__` | provider | not set | any provider | Templates for `TemplateResponse`. |
| `fs.providers` `local` | provider | from `@spinajs/fs` | | Default provider of `FileResponse` and `ZipResponse`. |

```ts
export default {
  fs: {
    providers: [
      { service: 'fsNative', name: '__fs_http_templates__', basePath: '/app/views' },
      { service: 'fsNative', name: '__fs_http_response_templates__', basePath: '/app/views/responses' },
    ],
  },
  http: {
    AcceptHeaders: 1 | 2 | 4,
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `Response` (abstract) | No token: created with `new` by actions and by the error handler | the classes above | `OrmNotFound` (`@spinajs/orm-http`), `PrometheusResponse` (`@spinajs/telemetry`), `OidcResponse` (`@spinajs/authn-oidc`) | Extend `Response` (or `BadRequestResponse` for an error), set `_errorCode` and `_template`, or override `execute()` for full control. |
| Error response for an exception | `'__http_error_map__'` | see the table | | `@HandleException`; see [Error handling](11-error-handling.md). |
| `Templates` | `@spinajs/templates`, resolved by `HttpServer` | pug from `@spinajs/templates-pug` | | See [`@spinajs/templates`](../templates/README.md). |

Members you use when extending `Response`:

| Member | Meaning |
| --- | --- |
| `protected _errorCode: number` | Default status. |
| `statusCode` (get and set) | The status `execute()` answers with: `options.StatusCode`, else `_errorCode`; setting it sets `options.StatusCode`. A subclass that answers another status overrides the getter and the setter together: a getter alone hides the inherited setter, and an `onAfter` hook that sets the status then throws. `CodedHttpExceptionResponse` returns `options.StatusCode` when given, else the 4xx or 5xx status its exception carries, else 500 (see [Coded errors](11-error-handling.md#coded-errors)). The error handler reads it to choose the log level. |
| `protected _template: string` | Template name in `__fs_http_response_templates__` for HTML clients. |
| `protected responseData`, `protected options` | Constructor arguments. |
| `data` | Public accessor of `responseData`: a route middleware's `onAfter` reads or replaces the data with it. |
| `headers`, `cookies`, `setHeader(name, value)` | The headers and cookies the options carry, and a setter that replaces a header of the same name. For `onAfter` hooks. |
| `prepareResponse()` | Awaits the data. |
| `execute(req, res, next?)` | Returns a `(req, res) => void` or writes the answer itself and returns nothing. |

### `Response`: custom implementation

A negotiated response only needs a status and a template; it gets JSON, HTML and XML for free:

```ts sample
import { BaseController, BasePath, HTTP_STATUS_CODE, IResponseOptions, Ok, Param, Post, Response } from '@spinajs/http';

/** 202 Accepted with a Location header pointing at the job status. */
export class Accepted<T = any> extends Response<T> {
  protected _errorCode = HTTP_STATUS_CODE.ACCEPTED;
  protected _template = 'ok.pug';

  constructor(data: T, statusUrl: string, options?: IResponseOptions) {
    super(data, { ...options, Headers: [...(options?.Headers ?? []), { Name: 'Location', Value: statusUrl }] });
  }
}

@BasePath('exports')
export class ExportsController extends BaseController {
  @Post(':report')
  public start(@Param() report: string) {
    const jobId = `${report}-${Date.now()}`;
    return new Accepted({ jobId }, `/exports/jobs/${jobId}`);
  }

  @Post('jobs/:id')
  public status(@Param() id: string) {
    return new Ok({ id, state: 'running' });
  }
}
```

Override `execute()` when the body is not a model, for example a CSV text built by the response itself. For a list a client can also read as JSON, use [`ExportResponse`](#exports-through-accept):

```ts sample
import { BaseController, BasePath, Get, Response } from '@spinajs/http';
import * as express from 'express';

export class CsvResponse extends Response<Array<Record<string, unknown>>> {
  constructor(rows: Array<Record<string, unknown>>, protected filename: string) {
    super(rows);
  }

  public async execute(_req: express.Request, res: express.Response): Promise<void> {
    const rows = (await this.prepareResponse()) as Array<Record<string, unknown>>;
    const columns = rows.length ? Object.keys(rows[0]) : [];
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(this.filename)}`);
    res.send([columns.join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join('\n'));
  }
}

@BasePath('customers')
export class CustomersExportController extends BaseController {
  @Get('export.csv')
  public export() {
    return new CsvResponse([{ id: 1, name: 'ACME' }], 'customers.csv');
  }
}
```

### Functions behind the classes

An `execute()` that needs only part of the built-in work returns one of these. Each returns a `ResponseFunction`, `(req, res) => void`, that sets the status, the cookies and the headers of `options` and sends the body.

| Function | Sends |
| --- | --- |
| `httpResponse(model, template, options?)` | The negotiated answer described under [Content negotiation](#content-negotiation). |
| `jsonResponse(model, options?)` | JSON. `null` and `undefined` send no data. |
| `xmlResponse(model, options?, xmlOptions?)` | XML, with `XMLBuilder` options as the third argument. |
| `textResponse(model, options?)` | `JSON.stringify(model)` labelled `application/json`. |
| `htmlResponse(file, model, options?)` | The template at the local path `file`, rendered with `model`. |

A class that writes the body itself applies the options with `_setHeaders(res, options)` and `_setCoockies(res, options)` before it writes. `_setCoockies` signs the cookies marked `signed` and adds the defaults of `http.cookie.options`.

`mergeVary(...values)` returns the field names of several `Vary` values (`VaryValue`, a header value or `undefined`), each name once. `headerFields(value)` splits one value of any header that lists names, as sent.

## Important behaviour

- The status of a negotiated response is its `statusCode` getter: `options.StatusCode` when given, else the class's `_errorCode`, unless a subclass overrides the getter.
- A JSON answer with status 400 or above always goes through the error transformer named by `x-error-transform`; an unknown name answers 400 `invalid data transformer`.
- `Xml` and the XML branch wrap arrays and scalars in `<response>`; an object becomes the document root, so give it a single root key for well-formed XML.
- `TemplateResponse` needs the `__fs_http_templates__` provider, which the package does not configure.
- An action must return a `Response`. A plain object fails with 500; `undefined` answers 404.
- Response data is serialized as is with `res.json()` (`JSON.stringify`); map domain objects to plain data before returning them.
- `FileResponse` with a remote provider downloads a temporary copy on every request. A range request transfers the whole object first, and the copy's `ETag` and `Last-Modified` change on every request, so 304 and `If-Range` never match. Serve ranges from a local provider; redirect to a presigned URL for a remote one.
- The `compression` middleware compresses a 200 or 206 of a compressible type (SVG, JSON, text) of 1 KiB or more, unless `Cache-Control` holds `no-transform`. A compressed 206 is a gzip of a part, which range clients cannot use. Put `no-transform` in `headers` for ranged files.
- The `ETag` of a file is weak and built from its size and modification time. `http.etag: false` turns it off; no value makes it strong.
- `ZipResponse` is always an attachment and takes neither `disposition` nor `headers`. It hands every failure of `send` to the error handler as it is, so a 412 or 416 of a zip answers 500.

## Best practices

- Throw a mapped exception (`ResourceNotFound`, `Forbidden`, `BadRequest`) from services, and return `Ok`/`Created` from actions; the error handler picks the status.
- Use `Json` for endpoints called by scripts that must never get HTML, such as webhooks.
- Restyle the HTML error pages by pointing `__fs_http_response_templates__` at a copy of `lib/views/responses`.

## Patterns and antipatterns

```ts
// Don't: write to res and return nothing; the onAfter hooks of the route's middlewares never see this reply.
@Get('ping')
public ping(@Res() res: express.Response) {
  res.json({ pong: true });
}

// Do
@Get('ping')
public ping() {
  return new Ok({ pong: true });
}
```

```ts
// Don't: IResponseOptions.Headers stay on a 416 or 500 too, so a file that cannot be read is an error cached for a year.
return new FileResponse({ provider: 'plan-tiles', path, disposition: 'inline' }, { Headers: [{ Name: 'Cache-Control', Value: 'public, max-age=31536000, immutable' }] });

// Do: headers of the file answer go in `headers`; an error answer never carries them.
return new FileResponse({ provider: 'plan-tiles', path, disposition: 'inline', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
```

## Examples

### Download an invoice PDF and delete the generated copy

```ts sample
import { BaseController, BasePath, FileResponse, Get, Param } from '@spinajs/http';

@BasePath('invoices')
export class InvoiceDownloadController extends BaseController {
  /** GET /invoices/2026-0042/pdf → attachment "invoice-2026-0042.pdf" */
  @Get(':number/pdf')
  public pdf(@Param() number: string) {
    return new FileResponse({
      provider: 'invoices',
      path: `generated/${number}.pdf`,
      filename: `invoice-${number}.pdf`,
      mimeType: 'application/pdf',
      deleteAfterDownload: true,
    });
  }
}
```

### Redirect after login with a signed cookie

```ts sample
import { BaseController, BasePath, HTTP_STATUS_CODE, Post, Redirect } from '@spinajs/http';

@BasePath('session')
export class SessionController extends BaseController {
  @Post('/')
  public login() {
    return new Redirect('/dashboard', HTTP_STATUS_CODE.SEE_OTHER, {
      Coockies: [{ Name: 'theme', Value: 'dark', Options: { signed: true, httpOnly: true, sameSite: 'lax' } }],
    });
  }
}
```

## Related

- [Error handling](11-error-handling.md): exceptions to responses.
- [Data transformers](12-data-transformers.md): `x-data-transform` and `x-error-transform`.
- [Cookies](20-cookies.md): `Coockies` in `IResponseOptions`.
- [`@spinajs/templates`](../templates/README.md), [`@spinajs/templates-pug`](../templates-pug/README.md): HTML rendering.
- [`@spinajs/fs`](../fs/README.md): providers used by file responses.
