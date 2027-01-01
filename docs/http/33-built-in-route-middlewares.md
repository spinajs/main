# Built-in route middlewares

The package ships route middlewares that check the request's `Accept` and `Content-Type` headers, set cache headers, keep replies uncompressed, time a route, change its slow-request threshold, document the paging headers of a list or announce that a route is deprecated. Put one on a route, or on a controller for all its routes, with its decorator or with `@Middleware`.

The decorators `@Deadline`, `@BotCheck`, `@Idempotent` and `@RateLimit` have pages of their own: see the [list of decorators](14-route-middlewares.md#decorators).

## `@Accepts`

`@Accepts(types)` refuses a request with 406 when its `Accept` header allows none of `types`, which are `HttpAcceptHeaders` flags such as `HttpAcceptHeaders.JSON | HttpAcceptHeaders.HTML`.

The `Accept` header is matched with Express's `req.accepts()`, which honours lists, wildcards and `q` values. The value is the OR of the flag of every type the header allows:

| Type allowed by `Accept` | `HttpAcceptHeaders` |
| --- | --- |
| `application/json` | `JSON` (1) |
| `text/html` | `HTML` (2) |
| `application/xml`, `text/xml` | `XML` (4) |
| `text/plain` | `TEXT` (8) |
| `image/png`, `image/jpeg` | `IMAGE` (16) |
| `application/pdf` | `PDF` (32) |
| none of the above | `OTHER` (64) |

`*/*` or a missing header allows every type, so it sets every flag except `OTHER`. `@AcceptType()` gives an action the same value as an argument.

## `@Consumes`

`@Consumes(...types)` checks the request's `Content-Type` against `types` with Express's `req.is()`, which ignores parameters such as `charset`, and takes wildcards (`text/*`) and extensions (`json`). A request without a body (no `Transfer-Encoding`, no `Content-Length` or `Content-Length: 0`) passes, whatever its method. A body without a `Content-Type` is refused, an empty one sent with `Transfer-Encoding: chunked` too: the request announces a body. Every 415 is logged on the `http` logger like any error of the route, as the 406 of `@Accepts` is. The 415 answer is the error answer of `UnsupportedMediaTypeException`, the same shape as the 406 of `@Accepts`: a problem document whose `detail` names the accepted types, or the HTML error page for an HTML client. `@Consumes()` without a type throws `InvalidArgument` at import.

With `@Consumes` on both the controller and a route, the route's declaration replaces the controller's on that route.

```ts sample
import { BaseController, BasePath, Body, BodyField, Consumes, Ok, Post } from '@spinajs/http';

@BasePath('imports')
@Consumes('application/json')
export class ImportsController extends BaseController {
  @Post()
  public create(@Body() data: object) {
    return new Ok(data);
  }

  @Post('csv')
  @Consumes('text/csv')
  // The text parser reads text/csv only when http.bodyParsers.text.type lists it; @BodyField() takes that text whole.
  public csv(@BodyField() rows: string) {
    return new Ok({ size: rows.length });
  }
}
// POST /imports with Content-Type: text/plain -> 415 { detail: 'the request body must be application/json' }
```

## `@NoCompression`

`@NoCompression()` sends the replies of the route, or of every route of the controller, uncompressed whatever `Accept-Encoding` asks: its `onBefore` marks the response, and the `Compression` server middleware's filter, asked when the headers go out, leaves a marked response alone. A compression handler of your own can ask the same with `isCompressionSkipped(res)`. Use it for a body that is already compressed (an archive, an image), one the client reads as it streams, or one that mixes a secret with input the client controls, where compression would leak the secret through the length (BREACH). It is an `'outer'` middleware, so an answer an inner middleware gives is uncompressed too; an answer given before it ran, such as the policy gate's refusal, is still compressed.

```ts sample
import { BaseController, BasePath, Get, NoCompression, Ok } from '@spinajs/http';

@BasePath('exports')
export class ExportsController extends BaseController {
  @Get('report')
  @NoCompression()
  public report() {
    return new Ok({ rows: [] });
  }
}
```

## `@SlowThreshold`

`SlowRequestWarning` logs a request that took `http.slowRequest.thresholdMs` (1000 by default) or longer. `@SlowThreshold(ms)` sets another threshold for the route, or for every route of the controller; a route's own declaration wins over the controller's. `Infinity` never warns: use it for a long poll, a report export or a stream, which are slow on purpose. A negative value or `NaN` throws `InvalidArgument` at import.

`SlowThresholdMiddleware` is an `'outer'` middleware whose `onBefore` puts `ms` on `req.storage.slowThresholdMs`, which `SlowRequestWarning.onFinish` reads. A request the policy gate refused, or one that matched no route, keeps the configured threshold.

```ts sample
import { BaseController, BasePath, Get, Ok, SlowThreshold } from '@spinajs/http';

@BasePath('reports')
@SlowThreshold(5000)
export class ReportsController extends BaseController {
  @Get('daily')
  public daily() {
    return new Ok({ total: 3 });
  }

  @Get('export')
  @SlowThreshold(Infinity)
  public export() {
    return new Ok([]);
  }
}
```

## `RouteTiming`

`RouteTiming` adds a `route;dur=<ms>` entry to the `Server-Timing` header: the time from its `onBefore` to its `onAfter`, which covers the inner middlewares, the argument extraction, the action and the error handlers. It is an `'outer'` middleware, and it times error replies too. When the [`ServerTiming`](15-server-middlewares.md) server middleware is on, the entry joins its list, next to `total`; otherwise `RouteTiming` appends the header itself. A reply an action wrote to `res` itself gets no entry, since `onAfter` does not run for it.

```ts sample
import { BaseController, BasePath, Get, Middleware, Ok, RouteTiming } from '@spinajs/http';

@BasePath('search')
@Middleware(RouteTiming)
export class SearchController extends BaseController {
  @Get()
  public query() {
    return new Ok([]);
  }
}
// Server-Timing: route;dur=3.42, total;dur=4
```

`RouteTiming` is registered as `RouteMiddleware`, so `http.routes.middlewares: ['RouteTiming']` times every route.

## `CacheControl` and `NoStore`

`CacheControl(maxAge, options?)` sets `Cache-Control` on the replies of a GET, HEAD or FILE route; other routes do not mount it. `options` is an `ICacheControlOptions`, described below.

| Reply | `Cache-Control` |
| --- | --- |
| 2xx or 304 | `max-age=<maxAge>` and the options below |
| 2xx or 304 to a request with `Authorization`, or one that sets a cookie (`IResponseOptions.Coockies`, or `res.cookie()` before `CacheControl`'s `onAfter`; a cookie a later `onAfter`, such as a server middleware's, sets is not seen) | `private, max-age=<maxAge>`, even with `public: true`: a shared cache must not hand one client's answer or cookie to another |
| other 3xx | none, unless `redirects: true`: a redirect to a login page must not be kept for everyone |
| an error reply, or 400 and above | `no-store`, so a cache never keeps a failure |
| a reply that fails while it is sent (eg. its data rejects) | none: the error reply the failure is answered with drops the headers the `onAfter` hooks set for the failed reply |

| Option | Directive |
| --- | --- |
| `public: true` | `public`: shared caches may keep the reply. A reply to a request with `Authorization`, or one that sets a cookie, still goes out `private`; off by default |
| `private: true` | `private`: only the browser may keep the reply |
| `redirects: true` | 3xx replies get the directives too |
| `staleWhileRevalidate: <seconds>` | `stale-while-revalidate=<seconds>` (RFC 5861) |
| `immutable: true` | `immutable` (RFC 8246) |
| `vary: ['Cookie', 'Accept-Language']` | `Vary: Cookie, Accept-Language` on every reply except an error reply `CacheControl` marks `no-store`, added to what CORS, the answer or another hook already put in `Vary`, each field once. `['*']` alone sends `Vary: *` |

`maxAge` and `staleWhileRevalidate` must be non-negative integers, and `public` and `private` exclude each other; another value throws `InvalidArgument` when the route is built. A `Cache-Control` the answer set itself (`IResponseOptions.Headers`) or an earlier step set on `res` (the `no-store` of an authenticated request) is kept. With `CacheControl` on both the controller and the route, the route's wins: its `onAfter` runs first. A reply that depends on a request header (a session cookie, `Accept-Language`) must name it in `vary`, or a shared cache serves one client's reply to another. A field name that is not an HTTP token, an empty string, or `*` next to a name throws `InvalidArgument` when the route is built. In your own `onAfter` hook, `appendVary(res, ctx.response, ['X-Tenant'])` adds fields the same way. `spinajs doctor` reports `CacheControl` where it never runs or has nothing to cache (`CACHE001`), and `public: true` on a route with `@Access` or `@Policy` that names no `vary` (`CACHE004`).

`NoStore` sets `Cache-Control: no-store` and `Pragma: no-cache` on every reply of the route: in `onBefore`, so a reply the action writes to `res` itself has them, and again in `onAfter`, so they win over a `Cache-Control` the answer set itself and go out with error replies. Use it for answers that hold a secret: a token, a share link. A refusal of the policy gate comes before it and does not get them.

```ts sample
import { BaseController, BasePath, CacheControl, Get, Middleware, NoStore, Ok, Post } from '@spinajs/http';

@BasePath('products')
@Middleware(CacheControl, 300)
export class ProductsController extends BaseController {
  @Get()
  public list() {
    return new Ok([]);
  }
  // Cache-Control: max-age=300

  @Get('featured')
  @Middleware(CacheControl, 60, { staleWhileRevalidate: 30 })
  public featured() {
    return new Ok([]);
  }
  // Cache-Control: max-age=60, stale-while-revalidate=30

  @Post('share')
  @Middleware(NoStore)
  public share() {
    return new Ok({ link: 'https://example.com/s/abc' });
  }
  // Cache-Control: no-store, Pragma: no-cache
}
```

Both are registered as `RouteMiddleware`: `http.routes.middlewares: ['NoStore']` marks every route, `{ service: 'CacheControl', options: [60] }` every GET route. The `private` downgrade only sees `Authorization` and cookies set on the reply: a per-user reply authenticated by a session cookie the request carries, with no `no-store` from the authentication (authn-http sets one), goes out `max-age=60`, and a shared cache may keep it. Declare `private: true` or `NoStore` on routes that answer per user. `CacheControl` is `@NewInstance()`, so each declaration keeps its own options.

For one answer only, put the exported `NO_STORE` header (`{ Name: 'Cache-Control', Value: 'no-store' }`) in its `IResponseOptions.Headers`: `new Ok(body, { Headers: [NO_STORE] })`.

## `@Paged`

`@Paged()` on the method of a list route adds the paging headers to its API document. Do not put it on a controller: it would document them on the success answers of every route, such as create and delete. It has no hook and changes no reply: the headers come from the [`PagedOk` or `CursorOk`](10-responses.md#list-replies) the action returns.

| Decorator | Documents on the success answers |
| --- | --- |
| `@Paged()`, or `by: 'offset'` | `X-Total-Count`, `Content-Range`, `Link` |
| `@Paged({ by: 'cursor' })` | `Link` |

It mounts `PagedMiddleware`, which `@spinajs/http-swagger` asks for its [documentation](14-route-middlewares.md#in-api-documents). The compiler marks the route as a list with [paging headers](../manifest/07-recorded-facts.md#route-pagination) in the manifest, and the document `@spinajs/openapi` generates from the manifest shows the same headers.

```ts sample
import { BaseController, BasePath, Get, offsetLinks, Paged, PagedOk } from '@spinajs/http';

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('/')
  @Paged()
  public list() {
    return new PagedOk([{ id: 1 }], { total: 1, offset: 0, limit: 50, links: offsetLinks() });
  }
}
```

## `@Deprecated`

`@Deprecated(options: IDeprecationOptions)` on a route, or on a controller for every route of it, mounts `DeprecationMiddleware`, which announces the deprecation on every reply, error replies included:

| Option | Header |
| --- | --- |
| `since: Date`, required | `Deprecation: @<unix seconds>` (RFC 9745): when the route was deprecated |
| `sunset: Date` | `Sunset: <HTTP-date>` (RFC 8594): when the route stops answering |
| `link: string` | `Link: <link>; rel="deprecation"` (RFC 9745): a page about the deprecation and the way off it |

A missing `since` (RFC 9745 defines the header as a date only), an invalid `Date`, a `sunset` before `since`, or a `link` that is empty or holds spaces or angle brackets throws `InvalidArgument` at the decorator, so the module fails at import. A `Link` the answer set itself is kept: the deprecation link joins it. A reply that fails while it is sent (its data rejects) is answered with an error reply that carries none of these headers: the reply pipeline drops what the `onAfter` hooks set for the failed reply. With `@Deprecated` on both the controller and a route, the route's declaration replaces the controller's on that route; the same holds for a subclass of `DeprecationMiddleware` mounted with `@Middleware`, and for a class registered in its place with `DI.register(Mine).as(DeprecationMiddleware)`. Mounted by name (`http.routes.middlewares`), `DeprecationMiddleware` needs its options too: `{ service: 'DeprecationMiddleware', options: [{ since }] }`.

```ts sample
import { BaseController, BasePath, Deprecated, Get, Ok } from '@spinajs/http';

@BasePath('orders')
export class OrdersController extends BaseController {
  @Get('legacy-list')
  @Deprecated({ since: new Date('2026-01-01T00:00:00Z'), sunset: new Date('2026-12-31T23:59:59Z'), link: 'https://example.com/docs/orders-v2' })
  public legacyList() {
    return new Ok([]);
  }
}
// Deprecation: @1767225600
// Sunset: Thu, 31 Dec 2026 23:59:59 GMT
// Link: <https://example.com/docs/orders-v2>; rel="deprecation"
```

The route documentation says so too:

- The compiler records `@Deprecated` on a route or a controller in the manifest as `doc.deprecated` of the route, as the JSDoc `@deprecated` tag does, so the OpenAPI document `@spinajs/openapi` generates from the manifest marks the operation `deprecated: true`. It does not see a `DeprecationMiddleware` mounted with `@Middleware`, nor the inherited routes of a `@Deprecated` subclass.
- At runtime both controller metadata providers (`ManifestControllerMetadata` and `CacheControllerMetadata`, which http-swagger reads) mark every route whose own or controller middlewares include a `DeprecationMiddleware`, however it was mounted and inherited ones included, through `withDeprecatedRoutes(controller, documentation)`. A metadata provider of your own calls it on the documentation it returns.

## Related

- [Route middlewares](14-route-middlewares.md): the hooks and the order they run in, and how to mount a middleware on every route.
- [Server middlewares](15-server-middlewares.md): `Compression`, `SlowRequestWarning` and `ServerTiming`, which three of these work with.
- [Request deadlines](29-request-deadlines.md): answer 504 when a route takes too long.
