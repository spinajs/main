# Request storage and tracing

Every request carries `req.storage`, a per-request object that the server middlewares fill: request id, W3C trace ids, client address, timings and perf counters. While the action runs, the same object is the store of a DI-singleton `AsyncLocalStorage`, so services deep in the call stack read it without a `req` parameter, and `@spinajs/log` merges its ids into every log line. Packages extend it with their own fields through TypeScript declaration merging.

## How it works

Per request, the server middlewares fill `req.storage` in `Order`:

1. `TracingMiddleware` (Order -3) starts the OpenTelemetry SERVER span in `onAround`, as a child of an inbound `traceparent`, and runs the rest of the request with it active. Its `onFinish`, when the request finishes, names it `<METHOD> <route path>` (`http.route`) if a route matched, sets `url.path` and `http.response.status_code`, and ends it. `url.path` is the route path as declared (`/reset/:token`), not the request path (`/reset/8f3c...`), because a path segment can carry a secret and a trace backend keeps it. A request whose path a route serves only with another method gets that route's path (the span keeps the method as its name and has no `http.route`); a request whose path no route serves gets `<unmatched>`. The span carries no query string (`url.query`, `url.full`). ERROR on a 5xx (`error.type` is the status) and on a client that left before the status line went out (`error.type` `aborted`, no status code). A streamed reply the client closed after its status line keeps that status and gets `spina.http.aborted: true`. A method outside the standard ones is recorded as `_OTHER` (`http.request.method_original` keeps it) and the span is named `HTTP`. A failure to start the span is logged and the request runs untraced.
2. `HttpServer`'s first handler, before `http.middlewares` and every server middleware, sets `req.storage` with `responseStart`, the time the request came in. Every duration below counts from it, so it includes `http.middlewares` and the server middlewares before Order 2.
3. `RequestId` (Order 1) sets `requestId` (UUID v4) and the `x-request-id` response header, then `traceId`, `spanId` and the outbound `traceparent` response header from the active server span. Without one (`tracing.enabled: false`) it makes the ids itself: it continues the inbound `traceparent` header, or starts a new trace.
4. `RealIp` (Order 1; `AuthnRealIp` with `@spinajs/authn-http`) sets `realIp`; see [Client IP](17-client-ip-and-trust-proxy.md).
5. `ResponseTime` (Order 2), in `onAfter`, when the reply is ready, sets `responseEnd`, `responseTime` (ms) and the `x-response-time` header.
6. `ServerTiming` (Order 2) creates `serverTiming = []` in `onBefore`; its `onAfter` appends `total` and writes the `Server-Timing` header from all entries, after the route middlewares' `onAfter` (`RouteTiming`'s `route` entry).
7. `AccessLog` (Order 2) logs one line in `onFinish`, aborted requests too: `aborted: true`, with the status only when the headers were already sent. A request answered before Order 2, such as a CORS preflight, is not logged.
8. `SlowRequestWarning` (Order 2) warns in `onFinish` when the request took `thresholdMs` or longer; an aborted request is not judged.
9. `PerfRollup` (Order 2) creates `perf = { requestId, byName: {} }` in `onBefore` and flushes it to the `Perf` sinks of `@spinajs/log` in `onFinish`, labelled with method, the matched route's path (else `<unmatched>`) and status. An aborted request is not flushed.

Then the action handler runs argument extraction and the action inside `AsyncLocalStorage.run(req.storage, ...)`. Code called from there reads the same object with `DI.resolve(AsyncLocalStorage).getStore()`.

Under the server span, each policy of the route runs in a `policy <Policy>` span (`spina.policy.name`, `spina.policy.result` `allow` or `deny`; a refusal sets ERROR), and argument extraction and the action run in a `route <Controller>.<action>` span (`spina.route.controller`, `spina.route.action`; a throw sets `error.type` to the error's class, and ERROR unless it is answered with a 4xx). Route middlewares and the reply run under the server span.

### Errors on spans

A request answered with a 5xx marks the server span ERROR with `error.type` set to the status code. A `route`, `policy`, `authz.check` or `authn.authenticate` span whose code throws gets `error.type` set to the error's class. When that span is ERROR (always, except a route error answered with a 4xx), its status message is the same class name. No span carries the error's message or an `exception` event, because an error's text can hold query parameters and payloads. The text is in the log line of the request, which has the same `traceId` and `spanId` (see [`req.storage` fields](#reqstorage-fields)), so a trace leads to it by trace id. To keep the message on a span of your own, pass `markSpanError` from `@spinajs/tracing` as the fourth argument of `withSpan`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.accessLog.enabled` | `boolean` | `true` | | `AccessLog` on or off. Lines go to the `http.access` logger. |
| `http.serverTiming.enabled` | `boolean` | `true` | | `Server-Timing` header on or off. |
| `http.slowRequest.enabled` | `boolean` | `true` | | Slow-request warnings on or off (`http` logger). |
| `http.slowRequest.thresholdMs` | `number` | `1000` | ms | Requests at or above it are logged at `warn`. |
| `http.perf.enabled` | `boolean` | `true` | | Per-request perf rollup on or off. |

```ts
export default {
  http: {
    accessLog: { enabled: true },
    // Server-Timing exposes internal durations to any client; switch it off on public APIs.
    serverTiming: { enabled: false },
    slowRequest: { enabled: true, thresholdMs: 500 },
    perf: { enabled: true },
  },
};
```

### `req.storage` fields

| Field | Set by | Meaning |
| --- | --- | --- |
| `requestId` | `RequestId` | Correlation id; also `x-request-id` and `@RequestId()`. |
| `traceId`, `spanId` | `RequestId` | W3C trace context, merged into log lines. |
| `realIp` | `RealIp` | Client address; also `@Ip()`. |
| `proxyTrust` | `RealIp` | The parsed proxy trust `realIp` came from; read it with `requestProxyTrust(req)`. |
| `responseStart` | `HttpServer` | When the request came in (`Date`). |
| `responseEnd`, `responseTime` | `ResponseTime` | Timing; both exist only once the reply is ready, and not for static files or replies an action wrote to `res` itself. |
| `serverTiming` | `ServerTiming` | `IServerTimingEntry[]`: `{ name, dur?, desc? }`; push your own. |
| `perf` | `PerfRollup` | `IPerfScope` accumulator filled by the `Perf` facade. |
| `signal`, `deadline` | `RequestDeadline`, `@Deadline` | `AbortSignal` aborted at the deadline or when the client goes away, and the deadline in epoch ms; see [Request deadlines](29-request-deadlines.md). |
| `slowThresholdMs` | `@SlowThreshold(ms)` | The route's own slow-request threshold; `SlowRequestWarning` uses it in place of `http.slowRequest.thresholdMs`. |
| `IdempotencyKey` | `@Idempotent` | The scoped key (SHA-256 hex) of the claimed `Idempotency-Key`, while the route runs; see [Idempotency-Key](26-idempotency.md#the-key-on-the-request-store). |

The access log line carries `method`, `path` (the matched route's path, `/reset/:token`, with query values redacted; the static mount, `/public/*`, for a file `StaticFiles` served; `<unmatched>` when no route serves the path: a 404, but also any request a server middleware answered on such a path), `status`, `ms`, `ip`, `requestId` and `userAgent`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `IActionLocalStoregeContext` | interface of `req.storage` | the fields above | `language` (`@spinajs/intl-http`), authz principal and decision fields (`@spinajs/authz-http`) | Add fields with `declare module '@spinajs/http' { interface IActionLocalStoregeContext { ... } }` and fill them from a server middleware's `onBefore`. |
| `AsyncLocalStorage` | Class `AsyncLocalStorage` from `node:async_hooks`, DI singleton (unregistered, resolves to itself) | one instance shared by `@spinajs/http` and `@spinajs/log` | | Do not replace; read it with `DI.resolve(AsyncLocalStorage)`. |
| `AccessLog`, `ServerTiming`, `SlowRequestWarning`, `PerfRollup`, `ResponseTime` | `ServerMiddleware` list, Order 2 | themselves | | `DI.register(Mine).as(AccessLog)` and so on; see [Server middlewares](15-server-middlewares.md#replacing-a-shipped-middleware). |
| `RequestId` | `ServerMiddleware` list, Order 1 | itself, exported as `RequestIdMiddleware` | | `DI.register(Mine).as(RequestIdMiddleware)`. Call `super.onBefore(ctx)`, or the trace ids are missing. |

### `IActionLocalStoregeContext`: custom fields

Carry the tenant of each request in the storage, so repositories pick it up without a `req` parameter:

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI, Injectable } from '@spinajs/di';
import { IActionLocalStoregeContext, IMiddlewareContext, ServerMiddleware } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    tenant?: string;
  }
}

/** Order 1.5: after RequestId and RealIp (1). */
@Injectable(ServerMiddleware)
export class TenantFromHost extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 1.5;
  }

  public onBefore({ req, storage }: IMiddlewareContext) {
    // acme.app.example.com → acme
    storage.tenant = req.hostname.split('.')[0];
  }
}

/** Any service called from an action. */
export class InvoiceRepository {
  public tableFor(): string {
    const storage = (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IActionLocalStoregeContext>).getStore();
    if (!storage?.tenant) {
      throw new Error('no tenant in this context');
    }
    return `${storage.tenant}_invoices`;
  }
}
```

## Important behaviour

- `AsyncLocalStorage.run()` wraps argument extraction and the action, and the route middlewares' `onAfter` and `onFinish`. Policies, `onBefore` and `onAround` route middlewares and server middlewares run outside it: read `req.storage` (`ctx.storage`) there.
- `x-request-id` and `traceparent` are set in `onBefore`, so every answer has them, static files included. `x-response-time` and `Server-Timing` are set in `onAfter`, so only framework replies have them: not static files, nor replies an action wrote to `res` itself.
- An inbound `traceparent` is continued, so a client can choose the trace id of its request.
- `Server-Timing` is on by default and reveals internal timings to every client.
- The access log, the slow request warning, the CSRF refusal, the body limit warning and the error log lines redact query values (`/a?token=x` → `/a?token=[redacted]`) and log the matched route's path in place of the request path (`/reset/:token`), so a path parameter's value is not logged. A request whose path a route serves only with another method is logged with that route's path; a request whose path no route serves is logged as `<unmatched>`, with its query values redacted, and its 404 `detail` is a fixed `Route not found`. A file `StaticFiles` served is logged as its mount, `/public/*`, never by its file name, which can be a capability URL ([Static files](01-http-server.md#static-files)). The server span's `url.path` and the perf rollup's `route` label follow the same rule, so a scan of a million paths adds no label. For a path a route serves only with another method, `@spinajs/telemetry`'s metric `route` label is `<unmatched>` (it reads only the router's match), while these log lines, the perf label and `url.path` carry the route's path. The `@spinajs/audit-http` record (only parameters with sensitive names are redacted) still carries the request path: keep secrets out of paths where you can.
- Every request gets a new `requestId`; an inbound `x-request-id` is not reused.
- A request a handler of `http.middlewares` refuses is answered before every server middleware: it gets no server span and no `x-request-id`. The built-in body parsers and `http.bodyLimits` run later, so their 400 and 413 have both, unless the list holds a handler of your own: `http.bodyLimits` then runs before the list.

## Best practices

- Use `@RequestId()` in error bodies or support pages so users can quote it; the same id is on the access log line.
- Push phase timings to `req.storage.serverTiming` in development builds only, or switch `ServerTiming` off in production.
- Put request-scoped data on `req.storage` with a typed `declare module` augmentation instead of `any` casts.

## Patterns and antipatterns

```ts
// Don't: module-level variables for request data leak between concurrent requests.
let currentTenant: string;

// Do: put it on req.storage and read it through AsyncLocalStorage.
req.storage.tenant = tenant;
```

## Examples

### Add a database phase to `Server-Timing`

```ts sample
import { BaseController, BasePath, Get, Ok, Req, Request } from '@spinajs/http';

@BasePath('dashboard')
export class DashboardController extends BaseController {
  @Get('/')
  public async index(@Req() req: Request) {
    const started = Date.now();
    const widgets = await Promise.resolve(['sales', 'traffic']);

    // Server-Timing: db;dur=3;desc="widgets", total;dur=5
    req.storage.serverTiming?.push({ name: 'db', dur: Date.now() - started, desc: 'widgets' });

    return new Ok({ widgets });
  }
}
```

## Related

- [Server middlewares](15-server-middlewares.md): the `Order` table.
- [Client IP and trusted proxies](17-client-ip-and-trust-proxy.md): `realIp`.
- [Route arguments](04-route-arguments.md): `@RequestId()`, `@Ip()`.
- [`@spinajs/log`](../log/README.md): trace context, ambient log context and `Perf`.
