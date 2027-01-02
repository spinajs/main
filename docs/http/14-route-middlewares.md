# Route middlewares

A route middleware runs code around one route, around every route of a controller, or around every route of the app: before the action, on the reply before it is sent, and after the response finished. Use it for cross-cutting work that belongs to specific endpoints, such as audit logging, cache headers or a content-type check. For work on every request of the server, use a [server middleware](15-server-middlewares.md).

## How it works

**At startup**, for each route, `BaseController.resolve()`:

1. Resolves the [global middlewares](#global-route-middlewares), then the controller's, then the route's, with `container.resolve(type, options)`.
2. Keeps those whose `isEnabled(route, controller)` returns `true`. This is decided once, not per request.
3. Calls `onRegister(route, path, controller)` of each kept middleware that has one. A throw fails the registration.
4. Builds the handler chain from the hooks each middleware implements; a middleware with no hook adds nothing to the chain.

**Per request**, the route runs this timeline:

```
onAround / onBefore                 each 'beforePolicy' middleware, in entry order (see below)
@Idempotent replay check            replays a completed key of an unrestricted principal, skipping the gate
policy gate                         refuses the request, or lets it through
onAround / onBefore                 each 'outer' middleware, then each 'inner' one, in entry order
action                              returns a Response, or throws
error handlers                      on a throw: @OnError, http.errors.handlers, the error map
reply pipeline                      once for the reply, whichever produced it:
  onAfter                             each entered middleware, inner (last entered) first
  contract check                      with http.contractTesting on: the JSON body against its schema
  response.execute()                  serialisation, headers, send
onFinish                            each entered middleware, inner first, once the response finished or the client went away
```

The reply pipeline handles every framework reply of the route: the `Response` the action returned, an error reply (from an `@OnError` handler, an `http.errors.handlers` service or the error map), a `Response` an `onBefore` returned, and a reply an `@Idempotent` route replays. Every `onAfter` sees each of them, and [contract testing](../testing/02-contract-tests.md) checks each of them once, after the last `onAfter`.

### Entered middlewares

Only a middleware the chain entered gets `onAfter` and `onFinish`, and they run in the exact reverse of the entry order. The entry order is the chain order: `'beforePolicy'`, then `'outer'`, then `'inner'`, and within a stage the [global](#global-route-middlewares) ones in config order, then the controller's, then the route's, the last two in declaration order (decorators apply bottom-up, so the lowest `@Middleware` of a list is entered first). A middleware is entered when the chain reached it and its `onBefore` resolved, or when the chain reached it and it has no `onBefore`. An around middleware is entered when its `onAround` starts.

| Case | Entered |
| --- | --- |
| The policy gate refused the request | the `'beforePolicy'` ones; none after the gate |
| An `@Idempotent` route replayed before the policy gate | the `'beforePolicy'` ones; none after them |
| An `onBefore` threw | the middlewares before it; not this one, and none after it |
| An `onBefore` returned a `Response` | the middlewares before it and this one; none after it |
| The action threw | every enabled middleware |

## Hooks

Every hook is optional; a middleware implements only those it needs.

| Hook | Runs | Gets | Can |
| --- | --- | --- | --- |
| `isEnabled(route, controller): boolean` | once per route, at startup | the route and the controller | keep the middleware off this route; `true` unless overridden |
| `onRegister?(route, path, controller)` | once per route, when it is mounted | the route, the mounted path and the controller | check configuration, load an optional dependency; a throw fails the registration |
| `onBefore?(ctx): void \| Response \| Promise<void \| Response>` | before the action, in chain order | `IMiddlewareContext` | change `req`, set headers, throw to refuse, return a `Response` to answer |
| `onAfter?(ctx): void \| Promise<void>` | in the reply pipeline, before the reply is sent | `IReplyContext` | read or change the reply: `ctx.response`, its `data`, the headers on `ctx.res`; read `ctx.error` |
| `onFinish?(ctx): void \| Promise<void>` | once the response finished or the client went away | `IFinishContext` | log, record metrics; a throw is logged on the `http` logger |
| `onAround?(invocation, proceed): Promise<void>` | wraps the rest of the chain | `IRouteInvocation` and `proceed` | see [Around middlewares](34-around-middlewares.md) |
| `documentation?(route): IRouteMiddlewareDoc \| undefined` | when an API document is generated, on the instance mounted on the route (`BaseController.MountedMiddlewares(method)`) | the route | describe the answers it gives instead of the route (`responses`), the headers it sets on the route's own success answers (`headers`) and `x-` extensions, and the request headers it reads (`requestHeaders`); see [In API documents](#in-api-documents) |

### Contexts

| Type | Members |
| --- | --- |
| `IMiddlewareContext` | `req`, `res`, `storage` (the same object as `req.storage`), and for a route middleware `route`, `controller` and `path` (`http:<METHOD> <mounted path>`) |
| `IReplyContext` | `IMiddlewareContext` plus `response: Response` (the reply about to be sent; a hook may replace it) and `error?: unknown` (the error the reply answers, when it is an error reply) |
| `IFinishContext` | `IMiddlewareContext` plus `aborted: boolean` (`true` when the client went away before the response finished) and `settled: Promise<{ error?: unknown }>` (resolves when the action ended, with the error it threw; see below) |
| `IRouteInvocation` | `IMiddlewareContext` with `route`, `controller` and `path` always set |

A route middleware's hooks get the route fields set. The fields are optional on `IMiddlewareContext` because the same base class, `HttpMiddleware`, carries [server middlewares](15-server-middlewares.md), whose `onBefore` and `onAround` run before routing and get only a [best-effort match](15-server-middlewares.md#the-route-before-routing).

### Reading and changing the reply

To read or change the reply of a route, write a middleware and do it in `onAfter(ctx)`: read or replace `ctx.response.data`, set `ctx.response.statusCode`, call `ctx.response.setHeader(name, value)`, or replace `ctx.response`. A header the hook sets on `ctx.res` replaces the answer's own one of the same name, except `Vary`: both are joined. To observe the reply that was sent, read the `reply` of the `IRouteOutcome` that `proceed()` resolves with in an [`onAround`](34-around-middlewares.md). The response capture behind `proceed()` and `@Idempotent` is internal to `@spinajs/http`: nothing else can attach to it.

### Answering in `onBefore`

An `onBefore` that returns a `Response` answers the request. No later middleware and no action runs. The `Response` goes through the reply pipeline as a success reply, without `ctx.error`: the `onAfter` of every entered middleware, including the one that answered, sees it.

```ts sample
import { BaseController, BasePath, Get, IMiddlewareContext, Middleware, NoContent, Ok, Response, RouteMiddleware } from '@spinajs/http';

/** Answers a probe from the load balancer without running the route. */
export class ProbeShortcut extends RouteMiddleware {
  public async onBefore({ req }: IMiddlewareContext): Promise<void | Response> {
    if (req.headers['x-probe'] === '1') return new NoContent(null);
  }
}

@BasePath('status')
@Middleware(ProbeShortcut)
export class StatusController extends BaseController {
  @Get()
  public index() {
    return new Ok({ up: true });
  }
}
```

### Error replies

`onAfter` runs for error replies too, with `ctx.error` set to the error the reply answers. A middleware that must act on success only returns early when `ctx.error !== undefined`.

### A throwing `onAfter`

A throwing `onAfter` turns the reply into the error reply for its error, as an error of the action would get: the route's `@OnError` handlers see it at the `'after'` stage, then the `http.errors.handlers` services, then the error map. The hooks that already ran do not run again; the remaining ones see the error reply, with `ctx.error`. A further throw while the hooks run on that error reply is logged on the `http` logger and the error reply is sent as it is, so a failing hook never loops.

### AsyncLocalStorage

The action runs inside the AsyncLocalStorage context of `req.storage`, so the services it calls read the request's store. `onAfter` and `onFinish` run inside the same context: a service called from them reads the store the action saw. `onBefore` and `onAround` run outside it; pass `ctx.storage` to a service called from them.

### Replies the framework does not send

When the headers are already sent as the reply pipeline starts, because an action wrote `res` itself (`res.send()`, `res.pipe()`, `res.sendFile()`), no `onAfter` runs: the reply can no longer change. `onFinish` still runs. An action that wrote `res` and returned nothing gets no 404.

### Stage

| `Stage` | Runs |
| --- | --- |
| `'beforePolicy'` | before the [policy gate](13-policies.md): it is entered first, so its `onAfter` and `onFinish` see a policy refusal (401, 403) as an error reply. The [`Audit`](../audit-http/01-audit.md) middleware of `@spinajs/audit-http` uses it. The policies always run after the `'beforePolicy'` middlewares: when an `onBefore` answers, the gate still runs, and a refusal replaces that answer; the action never runs. Two answers skip the policies, and the action does not run for either: an `@Idempotent` replay of an unrestricted principal's completed request, made right after this stage ([Replays before the policies](26-idempotency.md#replays-before-the-policies)), and the 504 of a [deadline](29-request-deadlines.md) that already passed. |
| `'outer'` | right after the policy gate, before every `'inner'` one |
| `'inner'` (unset) | after every `'outer'` one |

Keep `'beforePolicy'` for middlewares that must observe every request of the route, refused or not: logging, auditing, metrics. It runs for callers the policies would refuse, so it must not trust the principal or do work on its behalf.

An `'outer'` middleware runs right after the policy gate, before every `'inner'` one. An outer middleware that answers alone therefore skips the inner middlewares as well as the action. Within a stage, the [entry order](#entered-middlewares) holds. On the way out the order reverses: `onAfter` and `onFinish` of the inner middlewares run before those of the outer ones, and those of the `'beforePolicy'` ones run last.

### `onRegister`

`onRegister(route, path, controller)` runs once per route, when the route is mounted, and only for enabled middlewares. Check configuration or load an optional dependency there. A throw fails the registration with `RouteRegistrationException`, which names the middleware and the route.

### A reply shaped per principal

A middleware whose `onAfter` shapes the reply for the caller who asked says so on its class, so that a response cache
can refuse to give that reply to another caller without depending on the middleware's package:

```ts sample
import { IController, IReplyContext, IRoute, RouteMiddleware } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    seesCostPrices?: boolean;
  }
}

export class HideCostPrices extends RouteMiddleware {
  public static readonly PerPrincipalReply = true;

  public isEnabled(_route: IRoute, _controller: IController): boolean {
    return true;
  }

  public async onAfter({ response, storage, error }: IReplyContext): Promise<void> {
    if (error !== undefined || storage.seesCostPrices === true) return;
    const data: unknown = await response.data;
    if (Array.isArray(data)) response.data = data.map((row: object) => ({ ...row, costPrice: undefined }));
  }
}
```

A consumer reads the member from the class, `'PerPrincipalReply' in type && type.PerPrincipalReply === true`, where
`type` is the middleware's class or the `constructor` of a mounted instance. Only the value `true` counts: a missing
member, `'true'` or `1` do not, and neither does an instance property. The member is a `static readonly` with the literal
type `true`, so a subclass inherits it, and a subclass that redeclares it as `false` does not compile. Do not unset it in
a subclass: a middleware that does not shape the reply per caller is a separate class.

`AuthzFieldsMiddleware`, the field filter of `@Access(…, { fields: 'filter' })` of `@spinajs/authz-http`
([Field filters](../authz-http/06-field-filters.md)), declares it. `@ResponseCache` of `@spinajs/cache-http` refuses to
register a route with `scope: 'tenant'` or `'shared'` that mounts such a middleware on the route or on its controller.
A `DataTransformer` may declare it too: `AuthzFieldTransformer` (`x-data-transform: authz-fields`) does, and a request
that names such a transformer runs uncached, whatever the route's scope. Nothing in `@spinajs/http` reads the member.
On a route that mounts such a middleware, `@ResponseCache({ store: 'validator' })` never answers 304 before the action
([Tags and validators](../cache-http/01-tags-and-validators.md)).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Middleware(type, ...options)` | class or method | `type`: a `RouteMiddleware` class; `options`: constructor arguments | Adds the middleware to the controller (class) or the route (method). |
| `@Deadline(ms)` | class or method | positive milliseconds | Adds `DeadlineMiddleware`, which moves the request's deadline earlier, never later; see [Request deadlines](29-request-deadlines.md). |
| `@Accepts(types)` | class or method | `HttpAcceptHeaders` flags, eg. `HttpAcceptHeaders.JSON \| HttpAcceptHeaders.HTML` | Adds `AcceptsMiddleware`, which refuses the request with `ExpectedResponseUnacceptable`, answered as `NotAcceptable` (406), when the `Accept` header allows none of `types`. See [`@Accepts`](33-built-in-route-middlewares.md#accepts). |
| `@Consumes(...types)` | class or method | media types as `req.is()` takes them: `'application/json'`, `'text/*'`, `'json'` | Adds `ConsumesMiddleware`, which refuses a request with a body of none of `types` with `UnsupportedMediaTypeException`, answered as `UnsupportedMediaType` (415). See [`@Consumes`](33-built-in-route-middlewares.md#consumes). |
| `@NoCompression()` | class or method | none | Adds `NoCompressionMiddleware`, which keeps the `Compression` server middleware off the replies. See [`@NoCompression`](33-built-in-route-middlewares.md#nocompression). |
| `@SlowThreshold(ms)` | class or method | milliseconds, `Infinity` for never | Adds `SlowThresholdMiddleware`: the `SlowRequestWarning` server middleware judges the route's requests against `ms` in place of `http.slowRequest.thresholdMs`. See [`@SlowThreshold`](33-built-in-route-middlewares.md#slowthreshold). |
| `@BotCheck(name)` | class or method | a key of `http.bot.checks` | Adds `BotCheckMiddleware`, which asks a captcha or score service before the arguments are read. See [Bot checks](23-bot-check.md). |
| `@Idempotent(options?)` | method | see [Idempotency-Key](26-idempotency.md#options) | Adds `IdempotencyMiddleware` (`'outer'`), which runs the route once per `Idempotency-Key`. |
| `@Paged({ by? })` | method | `by`: `'offset'` (default) or `'cursor'` | Adds `PagedMiddleware`, which documents the paging headers of a `PagedOk` or `CursorOk` reply. See [`@Paged`](33-built-in-route-middlewares.md#paged). |
| `@Deprecated(options)` | class or method | `{ since: Date, sunset?: Date, link?: string }` | Adds `DeprecationMiddleware`, which sets `Deprecation`, `Sunset` and `Link: rel="deprecation"` on every reply. See [`@Deprecated`](33-built-in-route-middlewares.md#deprecated). |
| `@RateLimit(limit, windowSeconds, by?)` | class or method | `limit` per `windowSeconds`, counted per client address (`'ip'`, default) or per authenticated principal (`'principal'`) | Adds `RateLimitMiddleware` (`'outer'`), which answers 429 with `Retry-After` over the limit; one counter per route. See [Throttling](18-throttling.md#per-route-limits-ratelimit). |

## Built-in route middlewares

`@Accepts`, `@Consumes`, `@NoCompression`, `@SlowThreshold`, `RouteTiming`, `CacheControl`, `NoStore`, `@Paged` and `@Deprecated` are described in [Built-in route middlewares](33-built-in-route-middlewares.md).

## Global route middlewares

`http.routes.middlewares` mounts route middlewares on every route of every controller, before the controller's and the route's own `@Middleware` ones. An entry is one of:

- the class name of a type registered as `RouteMiddleware` (`@Injectable(RouteMiddleware)`), or of a `RouteMiddleware` class registered under its own name (`@Injectable()`);
- a `RouteMiddleware` class;
- `{ service, options }`: a name or a class, with `options` passed to the constructor as `@Middleware(Class, ...options)` passes them.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { GlobalRouteMiddlewareEntry, IReplyContext, RouteMiddleware } from '@spinajs/http';

export class NoSniff extends RouteMiddleware {
  public async onAfter({ res }: IReplyContext): Promise<void> {
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }
}

@NewInstance()
@Injectable(RouteMiddleware)
export class ApiVersion extends RouteMiddleware {
  constructor(protected Version: string = '1') {
    super();
  }

  public async onAfter({ res }: IReplyContext): Promise<void> {
    res.setHeader('Api-Version', this.Version);
  }
}

const middlewares: GlobalRouteMiddlewareEntry[] = [
  'RouteTiming', // by name: the built-in RouteTiming is registered as RouteMiddleware
  NoSniff, // by class
  { service: 'ApiVersion', options: ['2'] }, // as @Middleware(ApiVersion, '2')
];

// the app's config file
export default { http: { routes: { middlewares } } };
```

- Order: the global entries in config order, then the controller's, then the route's. `Stage` still applies on top: an `'outer'` middleware runs before every `'inner'` one, and an outer global one before an outer controller one. On the way out it reverses: a global middleware's `onAfter` and `onFinish` run after the controller's and the route's.
- A class that is also declared with `@Middleware` on the controller or the route is skipped as a global entry there, so it runs once per request: the `@Middleware` declaration, its position and its options win.
- `isEnabled(route, controller)` and `onRegister(route, path, controller)` are called per route, as for any route middleware. Use `isEnabled` to keep a global middleware off some routes.
- An entry is instantiated exactly as the same class in `@Middleware(Class, ...options)` on every route: `container.resolve(Class, options)` per route, so the class's lifetime decides sharing. A `@NewInstance()` class gets its own instance on each route; a singleton (the default) serves every route, together with any `@Middleware` of that class. A middleware that keeps per-route state, set in `onRegister`, must be `@NewInstance()`. Per-request state goes on `req.storage` or `res.locals`.
- The entries are checked at startup, by each controller before it builds its routes. A name that no registered `RouteMiddleware` has, a class that does not extend `RouteMiddleware`, or an entry of another shape fails the startup with `InvalidOption`, naming `http.routes.middlewares` and the entry. `spinajs doctor` reports an unknown name before that, as `CFG004`, with the closest registered name: from the loaded configuration with `--config`, else from the names `spinajs build` recorded in the manifest (`globalRouteMiddlewares`).
- Routes only: a request that matches no route, a static file or anything answered before routing does not run them. Use a [server middleware](15-server-middlewares.md) for those.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `RouteMiddleware` (abstract) | By class in `@Middleware(Class)`: `container.resolve(Class, options)`, the class's own lifetime (singleton by default). By name in `http.routes.middlewares`: a type registered as `RouteMiddleware`, or a `RouteMiddleware` class registered under that name, resolved per route the same way | none | `RouteTiming`, `CacheControl`, `NoStore`, `AcceptsMiddleware` (mounted by `@Accepts`), `ConsumesMiddleware` (mounted by `@Consumes`), `NoCompressionMiddleware` (mounted by `@NoCompression`), `SlowThresholdMiddleware` (mounted by `@SlowThreshold`), `PagedMiddleware` (mounted by `@Paged`), `DeprecationMiddleware` (mounted by `@Deprecated`) | Extend `RouteMiddleware` and implement only the hooks you need. To swap one everywhere, `DI.register(Mine).as(TheirMiddleware)` before `Controllers` resolves. |
| `HttpMiddleware` (abstract, extends `AsyncService`) | none: the base class of `RouteMiddleware` | none | none | Not extended directly: it declares the hooks `onBefore`, `onAfter`, `onFinish` and `onAround` with their contexts. A middleware that needs async setup overrides `resolve()`. |
| `sendReply(req, res, response, options?)` | function | the reply pipeline | none | Sends a `Response` through the `onAfter` hooks of the entered middlewares. An `onAround` that answers without `proceed()` uses it so the outer middlewares see its answer. `options` (`ISendReplyOptions`): `error`, the error the reply answers, which the hooks get as `ctx.error`; `errorReply` (`ErrorReplier`), which makes the reply (`IErrorReply`) for a throwing `onAfter` outside a route. |
| `resolveConfiguredTypes(key, base, entries, container)` | function | none | none | Turns the entries of a config key that lists services (`'Name' \| Class \| { service, options }`) into `{ type, entry, options }`, in config order, the way `http.routes.middlewares`, `http.errors.handlers` and `http.upload.middlewares` read theirs. A name is a type registered as `base` or a `base` subclass registered under that name. An unknown name, a class that does not extend `base` or an entry of another shape throws `InvalidOption` naming `key` and the entry. Instances are left to the caller. |

`RouteMiddleware` members, all optional:

| Member | Meaning |
| --- | --- |
| `isEnabled(route, controller): boolean` | Whether the middleware runs on this route. Called once at startup. Returns `true` unless overridden. `route.Middlewares` lists what `@Middleware` put on the route, as `IMiddlewareDescriptor` (`Type`, `Options`). |
| `Stage?: 'beforePolicy' \| 'outer' \| 'inner'` | Where the middleware runs in the chain; unset means `'inner'`. See [Stage](#stage). |
| `onRegister?(route, path, controller)` | Called once when the route is mounted, with the mounted path. |
| `onBefore?(ctx): void \| Response \| Promise<void \| Response>` | Before the action. A returned `Response` answers. |
| `onAfter?(ctx): void \| Promise<void>` | On every reply, before it is sent: `ctx.response`, `ctx.error`. |
| `onFinish?(ctx): void \| Promise<void>` | After the response finished, or the client went away (`ctx.aborted`). |
| `onAround?(invocation, proceed): Promise<void>` | Wraps the rest of the chain. See [Around middlewares](34-around-middlewares.md). |
| `documentation?(route): IRouteMiddlewareDoc \| undefined` | What the middleware adds to the route's API document. See [In API documents](#in-api-documents). |

### `RouteMiddleware`: custom implementation

Set `X-Robots-Tag` per route, with the directive as a `@Middleware` option:

```ts sample
import { NewInstance } from '@spinajs/di';
import { BaseController, BasePath, Get, IController, IReplyContext, IRoute, Middleware, Ok, RouteMiddleware, RouteType } from '@spinajs/http';

/** NewInstance: each @Middleware(RobotsTag, directive) keeps its own directive. */
@NewInstance()
export class RobotsTag extends RouteMiddleware {
  constructor(protected Directive: string = 'noindex') {
    super();
  }

  public isEnabled(route: IRoute, _controller: IController): boolean {
    // Only pages a crawler fetches.
    return route.Type === RouteType.GET;
  }

  public async onAfter({ res }: IReplyContext): Promise<void> {
    if (!res.hasHeader('X-Robots-Tag')) {
      res.setHeader('X-Robots-Tag', this.Directive);
    }
  }
}

@BasePath('catalog')
@Middleware(RobotsTag, 'noindex')
export class CatalogController extends BaseController {
  @Get('categories')
  public categories() {
    return new Ok(['lamps', 'chairs']);
  }

  // The route-level middleware is entered after the controller-level one, so its onAfter runs first: its header
  // is set when the controller-level one looks.
  @Get('prices')
  @Middleware(RobotsTag, 'noindex, nofollow')
  public prices() {
    return new Ok({ lamp: 49 });
  }
}
```

Headers set in `onAfter`, on `ctx.res` or with `ctx.response.setHeader()`, win over the `Response`'s own `IResponseOptions.Headers`. When `execute()` of the reply then fails (its data rejects), the headers the hooks set on `ctx.res` are put back as they were before the hooks, so the error reply the failure is answered with does not carry them: the reply pipeline adds every header the hooks set on `ctx.res`, even to the value it already had, to the response's headers, which `execute()` applies last. When a throwing `onAfter` turns the reply into an error reply, the headers the earlier hooks set on `ctx.res` are put back as they were, so the error reply never carries a header meant for the success reply; headers the error handlers set while making the error reply stay. A `Response` whose overridden `execute()` writes a header on `res` itself still wins over a hook. `Set-Cookie` is left out of this merge: the response's cookies are appended to those a hook set.

## Around middlewares

A middleware with an `onAround` hook wraps the rest of the chain: see [Around middlewares](34-around-middlewares.md), also for [state shared between the hooks](34-around-middlewares.md#state-between-stages).

## In API documents

A middleware that answers instead of the route, or sets headers on its answers, can say so in the route's API document. An API document generator (`@spinajs/http-swagger`) calls `documentation(route)` on each instance mounted on the route, after `onRegister`. `BaseController.MountedMiddlewares(method)` lists them in mount order, keyed by the route's method name like `Routes`. `undefined` adds nothing.

| `IRouteMiddlewareDoc` field | Type | Meaning |
| --- | --- | --- |
| `responses` | `Record<string, IDocumentedAnswer>` | The answers the middleware gives instead of the route, by status code |
| `headers` | `Record<string, IDocumentedHeader>` | Headers it sets on the route's own success answers |
| `requestHeaders` | `Record<string, IDocumentedRequestHeader>` | Request headers it reads, by header name; a generator adds each as a header parameter |
| `extensions` | ``Record<`x-${string}`, unknown>`` | Vendor extensions for the operation; arrays concatenate across middlewares |

| `IDocumentedAnswer` field | Meaning |
| --- | --- |
| `description` | Required |
| `headers` | `{ description, type: 'integer' \| 'string' }` by header name |
| `schema` | JSON schema of the body, rendered inline |
| `type` | A named type resolved like `@response 429 {AuthnError}`, used when there is no `schema` |
| `component` | A shared `components/responses` name: registered once, then referred to |
| `contentType` | Default `application/json` |

| `IDocumentedRequestHeader` field | Meaning |
| --- | --- |
| `description` | Required |
| `required` | Whether a request without the header is refused |
| `schema` | JSON schema of the header value |

`@spinajs/http-swagger` copies only the `x-` keys of `extensions` onto the operation, and leaves out a middleware whose `documentation()` throws, with a warning, without failing the document. How it merges the rest (a status from the JSDoc wins, a later middleware wins over an earlier one) is in [Policies and access](../http-swagger/05-policies-and-access.md#route-middlewares). `@RateLimit` documents its `429` this way: [Throttling](18-throttling.md#in-api-documents). `@Idempotent` documents its header and answers this way: [Idempotency](26-idempotency.md#api-documents).

```ts sample
import { BaseController, BasePath, Get, IRouteMiddlewareDoc, Middleware, Ok, RawJsonResponse, Response, RouteMiddleware } from '@spinajs/http';

/** Answers 503 while the reports database is migrated. */
export class ReportsMaintenance extends RouteMiddleware {
  public static active = false;

  public onBefore(): Response | undefined {
    return ReportsMaintenance.active ? new RawJsonResponse(503, { error: { code: 'E_MAINTENANCE' } }, { Headers: [{ Name: 'Retry-After', Value: '300' }] }) : undefined;
  }

  public documentation(): IRouteMiddlewareDoc {
    return {
      responses: {
        '503': {
          description: 'Reports are being migrated',
          component: 'ReportsMaintenance',
          schema: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string', enum: ['E_MAINTENANCE'] } } } } },
          headers: { 'Retry-After': { description: 'Seconds until the reports are back', type: 'integer' } },
        },
      },
    };
  }
}

@BasePath('reports')
@Middleware(ReportsMaintenance)
export class MaintainedReportsController extends BaseController {
  @Get()
  public daily() {
    return new Ok({ total: 3 });
  }
}
```

Every route of the controller documents `503` as a `$ref` to `#/components/responses/ReportsMaintenance`.

## Important behaviour

- `isEnabled()` runs once per route at startup; a middleware cannot switch itself on or off per request. Decide in `onBefore()` instead.
- `onBefore` and `onAfter` hooks are awaited one after another. A rejected `onBefore` goes to the route's error handlers; a rejected `onAfter` turns the reply into an error reply. `onFinish` hooks are started in order without waiting for each other, so a slow async `onFinish` (an audit write) does not hold back the others; a rejected one is logged.
- `onAfter` may replace `ctx.response` with another `Response`, or change the reply in place: `ctx.response.data` (the data `execute()` sends; `null` for a file, stream or buffer, and an `ExportResponse` has `mapRows()` for its rows), `ctx.response.statusCode`, `ctx.response.setHeader(name, value)`. The hooks that run after it, the `proceed()` outcome of an enclosing `onAround`, the reply `@Idempotent` stores and the client get the change; headers a hook adds, other than `Content-Type`, `Location` and `ETag`, are left out of the outcome's `reply` and of the stored reply.
- An error raised after the headers were sent (an action wrote `res`, then threw) gets no error reply: it is logged on the `http` logger, and a reply cut short drops the connection, as Express does.
- `onFinish` runs exactly once per request, after `finish`, or after `close` when the client went away (`ctx.aborted: true`). A streamed reply (SSE, a pipe) the client closed is `aborted` too, although its status and headers were sent: `ctx.res.headersSent` is then `true`.
- `ctx.settled` resolves once the action ended, with `error` set when it threw. After `aborted` the response is gone but the action runs on: `await ctx.settled` to learn whether it committed. A request whose action did not run (a policy or `onBefore` refusal, an early answer, a replay, a client gone before an `onAround` could proceed) resolves once the chain answered or stopped without it, with the error it answered. A deadline 504 sent in place of a running action does not resolve it: the action does. It is the same promise for every hook of the request, and it never rejects. An `onFinish` that waits on it should bound the wait: an action may never end.
- A singleton middleware resolved with different options keeps the first ones; use `@NewInstance()` for configurable middlewares. This holds across a global entry and a `@Middleware` of the same class too.
- `onResponse` is not a hook. A middleware that defines it, itself or through a base class, fails the route registration with `RouteRegistrationException`: it would otherwise compile and never run.

## Best practices

- Prefer [policies](13-policies.md) for allow/deny decisions; a policy failure is reported consistently and policies combine with AND/OR.
- Keep request data in locals or `ctx.storage`, not fields: one instance serves every request of the route.
- Use a server middleware for anything that must run on every request, including unmatched ones.

## Patterns and antipatterns

```ts
// Don't: decide per request in isEnabled(); it runs once at startup.
public isEnabled(route: IRoute) {
  return Date.now() % 2 === 0;
}

// Do: decide in onBefore().
public async onBefore({ req }: IMiddlewareContext) {
  if (req.headers['x-skip-audit']) return;
  // ...
}
```

## Examples

### Audit every write to an admin controller

The [`Audit`](../audit-http/01-audit.md) middleware of `@spinajs/audit-http` does this with redaction and an audit trail; this hand-written one shows the hooks.

```ts sample
import { Log, Logger } from '@spinajs/log';
import { BaseController, BasePath, Body, Del, IFinishContext, IMiddlewareContext, IReplyContext, IRoute, Middleware, NoContent, Ok, Param, Post, RouteMiddleware, RouteType } from '@spinajs/http';

export class AdminAudit extends RouteMiddleware {
  @Logger('audit')
  protected Log!: Log;

  public isEnabled(route: IRoute): boolean {
    return route.Type !== RouteType.GET;
  }

  public async onBefore({ req, controller, route, storage }: IMiddlewareContext): Promise<void> {
    this.Log.info({ method: req.method, route: `${controller?.BasePath}/${String(route?.Path)}`, ip: storage.realIp }, 'admin write started');
  }

  public async onAfter({ route, response, error }: IReplyContext): Promise<void> {
    this.Log.trace({ route: String(route?.Method), response: response.constructor.name, failed: error !== undefined }, 'admin write answered');
  }

  public onFinish({ req, res, aborted }: IFinishContext): void {
    this.Log.info({ method: req.method, url: req.originalUrl.split('?')[0], status: res.statusCode, aborted }, 'admin write finished');
  }
}

@BasePath('admin/users')
@Middleware(AdminAudit)
export class AdminUsersController extends BaseController {
  @Post('/')
  public create(@Body() user: object) {
    return new Ok(user);
  }

  @Del(':id')
  public remove(@Param() _id: number) {
    return new NoContent(null);
  }
}
```

## Related

- [Policies](13-policies.md): the gate before the middlewares.
- [Server middlewares](15-server-middlewares.md): global Express middlewares.
- [Responses](10-responses.md): the `Response` object `onAfter` receives as `ctx.response`.
- [Error handling](11-error-handling.md): the error handlers that produce error replies.
- [Controllers and routing](02-controllers-and-routing.md): where the chain is built.
