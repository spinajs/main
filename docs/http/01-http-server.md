# HTTP server

`HttpServer` owns the Express app and the Node `http` or `https` server. It builds the global middleware stack, serves static files, listens on `http.port` and shuts down gracefully. Resolve it once, after the controllers, and call `start()`.

## How it works

1. **Resolve.** `DI.resolve(HttpServer)` builds the singleton. `@Inject(Templates)` makes the template engine resolve first; `@Autoinject(ServerMiddleware)` collects every registered [server middleware](15-server-middlewares.md).
2. **`HttpServer.resolve()`** creates the Express app and sorts the server middlewares by `Order`, ascending.
3. It creates an HTTPS server when the top-level `https` key is `true` (reading `http.ssl.key` and `http.ssl.cert` from disk), otherwise an HTTP server. Both track open sockets and log server-level `error` events.
4. It logs where response templates live (`__fs_http_response_templates__` file provider), or that HTML error pages are off when the provider is missing.
5. It adds its own first handler, which creates `req.storage = {}`, then the raw Express handlers from `http.middlewares` (helmet by default), in array order.
6. It mounts each enabled server middleware (`handler()`, or its `onAround` and `onBefore` handlers), lowest `Order` first. The cookie parser (Order 0.5), the per-path body limits (3.4, see [Body size limits](04-route-arguments.md#body-size-limits)) and the body parsers (3.5) are server middlewares too: see [Body and cookie parsers](#body-and-cookie-parsers).
7. Among them, the `StaticFiles` server middleware (`Order` from `http.static.order`, default 4.5: after `CsrfGuard`, before authentication) serves every `http.Static` entry with `express.static`, each at its own `Route` with its own `Options`, deduplicated by `Route` and `Path`. An entry with `Enabled: false` is skipped without a warning, before the dedupe, so it never hides an enabled entry with the same `Route` and `Path`; `Enabled` acts only here, when the middleware resolves (see [Static entries switched by configuration](#static-entries-switched-by-configuration)). A missing directory is skipped with a warning when the middleware resolves. See [Static files](#static-files).
8. **`Controllers.resolve()`** (see [Controllers and routing](02-controllers-and-routing.md)) mounts one router holding every controller with `HttpServer.use()`.
9. **`start()`** adds, once per instance, the `NotFoundMiddleware` and `ErrorHandlerMiddleware` tail. Then it listens on `http.port` at `http.host` (every interface when not set), or on the pipe or socket path given in `http.port`, and emits `http.server.listening`.
10. **`stop()`** or **`dispose()`** emits `http.server.closing`, stops accepting connections, closes idle keep-alive sockets at once, and waits for in-flight requests. A request that still arrives on a kept-alive connection meanwhile gets a 503 with `Connection: close` from [`MaintenanceMode`](27-maintenance-mode.md). After `http.shutdownTimeout` ms it destroys the remaining sockets. It then emits `http.server.closed`.

```mermaid
sequenceDiagram
  participant App as App entry
  participant DI
  participant S as HttpServer
  participant C as Controllers
  App->>DI: resolve(Controllers)
  DI->>S: resolve() — Express app, req.storage, http.middlewares, server middlewares (parsers included), static
  DI->>C: resolve() — discover, build routers
  C->>S: use(ControllersRouter)
  App->>S: start()
  S->>S: 404 and error tail, listen(http.port)
  S-->>DI: emit http.server.listening
  App->>S: stop()
  S-->>DI: emit http.server.closing / http.server.closed
```

The resulting Express stack, top to bottom: `req.storage` → `http.middlewares` → server middlewares by `Order`, the parsers and the static files (4.5) among them → controllers router → the 404 → the global error answer. Every framework reply, the 404 and the error answer included, goes out through the [reply pipeline](15-server-middlewares.md#request-timeline).

### Lifecycle

| State (`LifecycleState`) | Entered when | `start()` | `stop()` |
| --- | --- | --- | --- |
| `Created` | constructed | listens | no-op |
| `Listening` | `listen` succeeded | no-op | closes |
| `Closing` | `stop()` began | waits for the close, then listens again | returns the same promise |
| `Closed` | close callback fired | listens again on the same port | no-op |

Read the state from `server.State` and the Node server from `server.Server`.

## Configuration

`IHttpServerConfiguration` is the type of the `http` key, `IHttpStaticFileConfiguration` of one `http.Static` entry and `HttpEtag` of `http.etag`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.port` | `number \| string` | `1337` | integer `0` to `65535`; digits as text (`'8080'`) are converted; a named pipe or Unix socket path holding `/` or `\` | Port `start()` listens on. `0` and `null` pick a free port. Any value holding `/` or `\` is a path: a path (eg. `\\.\pipe\<name>` from iisnode, or `/run/app.sock`) listens on that pipe or socket. An empty or blank string, other text and `true`/`false` fail the configuration check. An unset environment variable (`port: process.env.PORT` without `PORT`) keeps the default `1337`, because an `undefined` value does not replace the package default. |
| `http.host` | `string` | not set | an IP address or host name | Address `start()` listens on, eg. `127.0.0.1` for loopback only or a LAN address. A host name binds the first address its lookup returns. Not set: every interface. Not allowed with a path in `http.port`: `HttpServer` throws `InvalidConfiguration` when it resolves. |
| `https` | `boolean` | `false` | `true`, `false` | Top-level key, not under `http`. `true` creates an HTTPS server. `HTTPS_CONFIGURATION_SCHEMA` refuses anything else, `null` included. |
| `http.ssl.key` | `string` | `''` | file path | Private key file, read with `fs.readFileSync` when `https` is `true`. |
| `http.ssl.cert` | `string` | `''` | file path | Certificate file, read when `https` is `true`. |
| `http.middlewares` | `express.RequestHandler[]` | `defaultMiddlewares()`: `helmet(...)` | any Express handlers | Raw handlers added first, before every server middleware. Your list replaces the defaults; spread `defaultMiddlewares()` to keep them. |
| `http.bodyParsers.{json,urlencoded,text,cookies}` | object | see [Body and cookie parsers](#body-and-cookie-parsers) | `enabled` plus the options of the express or cookie-parser function | The built-in parser server middlewares. Typed `IBodyParsersConfiguration`; the keys are `BodyParserKind`. |
| `http.bodyLimits` | `{ path: string; limit: string }[]` | `[]` | `limit` as `16kb`, `1mb` | Per-path body limits, applied by `BodyLimits` (Order 3.4) just before the body parsers; see [Body size limits](04-route-arguments.md#body-size-limits). |
| `http.Static` | `{ Route?: string; Path: string; Options?: IHttpStaticFileOptions; Enabled?: boolean }[]` | `[{ Route: '/_static', Path: <package>/lib/static }]` | `Route` starts with `/` | Static directories, each served at its own `Route` (default `/static`). Packages and the app add entries: the lists concatenate. `Options` are the `express.static` options listed in [Static files](#static-files). `Enabled: false` leaves the entry unmounted; `true`, `false` or absent only, read once, when `StaticFiles` resolves; see [Static entries switched by configuration](#static-entries-switched-by-configuration). |
| `http.static.enabled` | `boolean` | `true` | | `false`: `StaticFiles` serves nothing. |
| `http.static.order` | `number` | `4.5` | any finite number | The `Order` of the `StaticFiles` server middleware; see [Static files](#static-files). |
| `http.shutdownTimeout` | `number` | `10000` | milliseconds | Grace period for in-flight requests on `stop()`. |
| `http.etag` | `'express' \| 'weak' \| 'strong' \| false` | `'express'` | | The `ETag` Express puts on replies, files and static files; see [ETag and 304](10-responses.md#etag-and-304). |
| `http.export.maxRows` | `number` | `10000` | integer, at least 1 | Most rows one export of a route with `@ExportRequest()` may hold, unless the route sets its own. The handler gets it and refuses a larger export; see [Exports through `Accept`](10-responses.md#exports-through-accept). |
| `http.AcceptHeaders` | `HttpAcceptHeaders` | `1 \| 2` (JSON and HTML) | bit flags `JSON` 1, `HTML` 2, `XML` 4 | Formats the response negotiation offers; see [Responses](10-responses.md#content-negotiation). |
| `http.FatalTemplate` | `string` | built-in "HTTP 500" page | HTML with an optional `{ticket}` | Page sent when even the error page fails to render. |
| `http.controllers.route.prefix` | `string` | `''` | path without slashes at the ends | Prefix for every controller route; see [Controllers and routing](02-controllers-and-routing.md#path-rules). |
| `system.dirs.controllers` | `string[]` | not set | directories | Where controllers are scanned; see [Controller discovery](03-controller-discovery.md). |
| `http.errors.handlers` | `{ service: string }[]` | `[]` | names of registered `ErrorHandlerService` classes | App-wide route error handlers; see [Error handling](11-error-handling.md#app-wide-handlers). |
| `http.routes.middlewares` | `GlobalRouteMiddlewareEntry[]` | `[]` | `RouteMiddleware` names or classes, `{ service, options }` | Route middlewares on every route, before the controller and route ones; see [Route middlewares](14-route-middlewares.md#global-route-middlewares). |
| `http.errors.{includeStack,includeFields}` | `boolean`, `string[]` | `false`, `[]` | | What an error body carries; see [Error handling](11-error-handling.md#configuration). |
| `http.cookie.*` | object | a public `secret`, `options: { maxAge: 900000, httpOnly: true }` | | Cookie signing key and defaults. Set your own `secret`; see [Cookies](20-cookies.md). |
| `http.trustProxy` | `number \| string \| string[] \| boolean \| null` | `null` | | Proxies whose `X-Forwarded-For` counts; see [Client IP](17-client-ip-and-trust-proxy.md). |
| `http.cors.*` | object | not set | | Allowed origins and headers; see [CORS](16-cors.md). |
| `http.compression.*` | object | `enabled: true`, `threshold: 1024`, `level: -1` | | Reply compression; see [Server middlewares](15-server-middlewares.md#configuration). |
| `http.accessLog.*`, `http.slowRequest.*`, `http.serverTiming.*`, `http.perf.*` | object | `enabled: true` each | | Request logs and timings; see [Request storage and tracing](19-request-storage-and-tracing.md#configuration). |
| `http.upload.middlewares` | array | `['FileInfoMiddleware']` | | Middlewares run for every uploaded file; see [Upload middlewares](09-upload-middlewares-and-uploaders.md). |
| `http.contractTesting.*` | object | `enabled: false`, `mode: 'throw'` | | Checks reply bodies in tests; see [Response contracts](31-response-contracts.md). |
| `http.csrf.*` | object | `enabled: true`, empty lists | | The default-deny `CsrfGuard`; see [CSRF guard](23-csrf-guard.md#configuration). |
| `http.bot.*` | object | `enabled: false` | | `@BotCheck` verifiers and checks; see [Bot checks](23-bot-check.md#configuration). |
| `http.throttle.*` | object | `enabled: false`, `ipv6Prefix: 64`, `rules: []` | | Per-IP, per-path rate limits; see [Throttling](18-throttling.md). |
| `http.maintenance.*` | object | `enabled: false`, `retryAfter: 60`, `allow: []` | | 503 answers during maintenance; see [Maintenance mode](27-maintenance-mode.md). |
| `http.concurrency.*` | object | `enabled: false`, `max: 500`, `retryAfter: 1` | | Load shedding over a cap of requests in flight; see [Concurrency limit](28-concurrency-limit.md). |
| `http.deadline.*` | object | `enabled: false`, `ms: 30000` | | A deadline for every request, 504 when nothing was sent by it; see [Request deadlines](29-request-deadlines.md). |

The default `http.middlewares` hold one handler:

| Handler | Settings | Why |
| --- | --- | --- |
| `helmet` | `referrerPolicy: 'strict-origin-when-cross-origin'` | helmet's default `no-referrer` makes browsers send `Origin: null` on same-origin form posts, which the [CSRF guard](23-csrf-guard.md) (and its `@spinajs/authn-http` subclass) refuses |

### Body and cookie parsers

The parsers are [server middlewares](15-server-middlewares.md) mounted through `handler()`. The body parsers run after CORS, `RequestId`, `RealIp`, the access log and the throttle, and before `CsrfGuard` (4) and authentication (5). A malformed body (400) or one over its limit (413) goes to the global error answer through the reply pipeline: the answer carries `x-request-id` and the CORS headers, and the access log and every server middleware entered before the parser see it.

| Server middleware | Order | `http.bodyParsers` key | Defaults | Why |
| --- | --- | --- | --- | --- |
| `CookieParserMiddleware` | 0.5 | `cookies` | secret from `http.cookie.secret` | signed cookies (see [Cookies](20-cookies.md)); before `IntlHttpMiddleware` (Order 1), which reads the language cookie |
| `BodyLimits` | 3.4 | none: `http.bodyLimits` | no rules: not mounted | [per-path limits](04-route-arguments.md#body-size-limits) |
| `JsonBodyParser` | 3.5 | `json` | `limit: '5mb'`; the raw bytes go to `req.rawBody` | feeds [`@RawBody()`](04-route-arguments.md); your `verify` runs after the raw bytes are stored, under `http.bodyLimits` paths too |
| `UrlencodedBodyParser` | 3.5 | `urlencoded` | `extended: true` | form posts |
| `TextBodyParser` | 3.5 | `text` | types `application/xml`, `text/xml`, `application/*+xml`, `limit: '5mb'` | feeds [`@FromXml()`](04-route-arguments.md) |

Each key takes `enabled` (default `true`; `false` mounts nothing) and the options of `express.json()`, `express.urlencoded()`, `express.text()` or `cookie-parser`; your keys merge over the defaults. Their types are `JsonBodyParserOptions`, `UrlencodedBodyParserOptions`, `TextBodyParserOptions` and `CookieParserOptions`. A parser limit answers 413 with `EntityTooLargeException`, as `http.bodyLimits` does. A server middleware below Order 3.5 sees no `req.body`; one below 0.5 sees no `req.cookies`.

The JSON parser answers 400 to a body with an own key `__proto__` at any depth, also under an `http.bodyLimits` path. An `express.json()` of your own in `http.middlewares` does not check it.

An `http.middlewares` list that holds `express.json()`, `express.urlencoded()`, `express.text()`, `cookieParser(...)` or `configuredCookieParser` keeps parsing with them: the matching built-in recognises that handler (express's and cookie-parser's own handlers, also inside a nested array, and the tagged `configuredCookieParser`; not a parser wrapped in a function of yours, nor a function of yours that only shares the name), is not mounted, and logs one warning. The other built-ins stay on: a list holding only `express.json()` also gets the form, XML-text and cookie parsers; switch off the ones you do not want with `enabled: false`. Such a list parses before every server middleware, so its failures get no request id or CORS headers. Move the options to `http.bodyParsers` and drop the handlers.

`http.bodyLimits` goes before `http.middlewares` whenever that list holds a handler the package did not ship (anything but `defaultMiddlewares()` and `configuredCookieParser`), since such a handler might read the body; its 413 then has no request id or CORS headers. With only the shipped handlers, `BodyLimits` runs at 3.4. A body something read before the limit (a server middleware below 3.4, say) answers 413 under a rule's path, with one warning: its size can no longer be bounded.

```ts
// config/http.ts in your app
import helmet from 'helmet';

export default {
  https: true,
  system: {
    dirs: {
      controllers: ['/app/dist/controllers'],
    },
  },
  http: {
    port: 8443,
    ssl: { key: '/run/secrets/tls.key', cert: '/run/secrets/tls.crt' },
    shutdownTimeout: 25000,
    controllers: { route: { prefix: 'api/v1' } },
    // Replacing the array drops the defaults: keep the ones you need.
    middlewares: [helmet({ referrerPolicy: { policy: 'strict-origin-when-cross-origin' } })],
    bodyParsers: {
      json: { limit: '1mb' },
      text: { enabled: false },
    },
    // signs and verifies cookies, CookieParserMiddleware included
    cookie: { secret: process.env.COOKIE_SECRET },
    Static: [
      { Route: '/assets', Path: '/app/public', Options: { maxAge: '7d', immutable: true } },
      { Route: '/downloads', Path: '/app/downloads', Options: { dotfiles: 'deny', index: false } },
    ],
  },
};
```

### Static files

The `StaticFiles` server middleware serves every `http.Static` entry. Its `Order` is `http.static.order`; a server middleware with an equal `Order` runs before or after it in registration order. Server middlewares below `http.static.order` still run for static files: at the default 4.5 a static file gets CORS, the request id, the access log, the throttle, the body parsers, the CSRF guard and any guard of yours placed there (a maintenance switch answers static requests too unless it lets their path through). It skips authentication (`AuthnMiddleware`, 5), `PrincipalMiddleware` (10) and `AccessEpochMiddleware` (11): no session lookup per asset, and neither the `authn.http.hooks.request` refusal hook nor the session `Cache-Control: no-store` applies to it. The server middlewares entered before it get `onFinish`, none gets `onAfter` (a static file is not a framework reply). A path under a static `Route` that is no file goes on to the later middlewares and routing; with `Options.fallthrough: false` it gets a bare 404 instead (403 for a denied dot file), and no later middleware runs.

The access log line, the slow request warning, the perf rollup `route` label and the server span's `url.path` name a static file by its mount, `<Route>/*` (`/public/*` for `Route: '/public'`), never by its file name: a file name can be a capability URL (an upload served under an unguessable name). Each entry is its own label, and query values stay redacted (`/public/*?v=[redacted]`). A path that falls through to routing is labelled as routing answers it (`<unmatched>` for the 404); the bare 404 or 403 of `Options.fallthrough: false` is the mount's answer and keeps the mount label.

Each entry's `Options` are the JSON-configurable `express.static` options, checked by the schema: `maxAge` (ms or an ms string such as `'1d'`), `immutable`, `dotfiles` (`'ignore'`, `'allow'`, `'deny'`), `etag`, `lastModified`, `index` (a file name, a list, or `false`), `extensions`, `fallthrough`, `redirect`, `acceptRanges`, `cacheControl`. `StaticFiles` is registered as `ServerMiddleware` like the others: register a subclass over it to change how a directory is served. The schema defaults `http.static.order` to 4.5 and an entry's `Route` to `'/static'`.

Static assets behind authentication need a higher order, for example `static: { order: 10.5 }` to serve them after the principal is known, with your own server middleware refusing unauthenticated requests. A number above the `Order` of your last server middleware, for example `1000`, places the static handler after all of them. `Infinity` is refused: the configuration takes only finite numbers.

### Static entries switched by configuration

`Enabled` keeps an entry in the list but leaves it unmounted. It is read once, when the `StaticFiles` middleware resolves; changing the value later neither mounts nor unmounts the folder until the application restarts (a `stop()` and `start()` of the server does not read it again).

`Enabled` must be `true`, `false` or absent. Any other value, such as the string `'false'` from an environment variable, `0` or `null`, stops the start with an `InvalidOption` that names the entry's `Route` and the value's type, so a switch meant to keep a folder closed never opens it by accident. Compare an environment variable instead of passing it through: `Enabled: process.env.DEBUG_STATIC === 'true'`.

A plain value is decided where the config file is written:

```ts sample
// config/http.ts
const isProduction = process.env.APP_ENV === 'production';

export default {
  http: {
    Static: [{ Route: '/debug', Path: '/app/debug-ui', Enabled: !isProduction }],
  },
};
```

To follow a key that another config file may set, give `Enabled` as a `ConfigVar` that returns a boolean. It is read when `StaticFiles` resolves, after every config file is merged. Arrays from all files are concatenated, so the entry stays in the list either way:

```ts sample
// config/http.ts
import { ConfigVar, Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

export default {
  http: {
    Static: [
      {
        Route: '/debug',
        Path: '/app/debug-ui',
        Enabled: new ConfigVar(() => DI.get<Configuration>(Configuration)?.get<boolean>('app.debugUi', false) === true),
      },
    ],
  },
};
```

### Configuration schema and file providers

The package registers the `http.configuration` JSON schema (`HTTP_CONFIGURATION_SCHEMA`) and the schema of the top-level `https` key (`HTTPS_CONFIGURATION_SCHEMA`) at import. The configuration validates the merged tree against it and fills its defaults. It checks `http.port`, `http.host`, `http.cookie.secret`, `http.trustProxy`, `http.cors`, `http.bodyLimits`, `http.bodyParsers` (`enabled` and `limit`), `http.static` (`enabled`, `order`), the `http.Static` entries, `http.etag`, `http.contractTesting`, `http.errors`, `http.routes`, `http.csrf`, `http.throttle`, `http.maintenance`, `http.concurrency`, `http.deadline` and `http.bot`.

The package configuration also adds three `fs.providers` entries and two `system.dirs` entries:

| Entry | Value | Used by |
| --- | --- | --- |
| `fs.providers` `__file_upload_default_provider__` | `fsNative` at `os.tmpdir()` | [File uploads](08-file-uploads.md) |
| `fs.providers` `__fs_http_response_templates__` | `fsNative` at `<package>/lib/views/responses` | HTML responses and error pages |
| `fs.providers` `__fs_controller_cache__` | `fsNative` at `<cwd>/__cache__/__controllers__` | [Controller cache](21-controller-cache-and-cli.md) |
| `system.dirs.locales` | `<package>/lib/locales` | translations |
| `system.dirs.cli` | `<package>/lib/cli` | the `http:controllers:cache` command |

`<package>` resolves to `node_modules/@spinajs/http` under `WORKSPACE_ROOT_PATH`, or under the current directory when that variable is not set.

## Events

`HttpServer` emits on the root DI container. Subscribe with `DI.on(event, listener)`; the listener receives the server.

| Event | When |
| --- | --- |
| `http.server.listening` | `listen` succeeded, once per `start()` |
| `http.server.closing` | `stop()` began, once per shutdown |
| `http.server.closed` | the Node server closed and sockets were destroyed |

A listener that throws is logged at `warn` and does not break `start()` or `stop()`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `HttpServer` | Class `HttpServer`, `@Injectable()`, singleton; resolved by `Controllers` (`@Autoinject`) and by the app entry | `HttpServer` | none shipped | Subclass and `DI.register(MyServer).as(HttpServer)` before anything resolves `HttpServer`. Override `resolve()` (call `super.resolve()` first) to add Express settings; call `use()` to add a handler. |
| `HttpBootstrapper` | `Bootstrapper` list, singleton | Attaches the last registered `DateTimeHydrator` to luxon `DateTime` | | See [Argument hydrators](06-argument-hydrators.md#datetimehydrator). |

### `HttpServer`: custom implementation

Subclass the server when you need Express settings that a middleware cannot set, such as `x-powered-by` or `query parser`, or a socket timeout on the Node server. `this.Express` exists after `super.resolve()`; `this.Server` returns the HTTP or HTTPS server.

```ts sample
import { DI } from '@spinajs/di';
import { HttpServer } from '@spinajs/http';

export class TunedHttpServer extends HttpServer {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Express.disable('x-powered-by');

    // Long-polling endpoints answer within 2 minutes; drop sockets idle longer than that.
    this.Server.setTimeout(120_000);
  }
}

// Register before the first resolve of HttpServer (eg. in a Bootstrapper or at the top of the entry file).
DI.register(TunedHttpServer).as(HttpServer);

async function main() {
  const server = await DI.resolve(HttpServer);
  await server.start();
}

void main();
```

## Important behaviour

- `start()` is idempotent and restartable. A second call while listening does nothing; `stop()` then `start()` listens again on the same port without stacking the 404 and error tail twice.
- `start()` rejects when `listen` fails. `EADDRINUSE` also logs the address and `is busy`.
- `stop()` and `dispose()` share one shutdown. Concurrent or repeated calls get the same promise and never reject.
- The shutdown watchdog is `unref`'d: it never keeps the process alive.
- Server middlewares are collected when `HttpServer` resolves. A `ServerMiddleware` module imported later is ignored.
- The controllers router is mounted after the static files. A static file wins over a route with the same path.
- At the default `http.static.order` a static file is served before authentication: never put private files in an `http.Static` directory without raising the order.
- `http.middlewares` replaces the whole default array. To keep the defaults, spread them: `middlewares: [...defaultMiddlewares(), requestId]`. `defaultMiddlewares()` and `missingDefaultMiddlewares(list)` are exported from `@spinajs/http`. `HttpServer` logs one warning at boot when the list lost the shipped helmet. It recognises the shipped handler by a tag, so your own `helmet()` counts as missing: ignore the warning when your handler does that work.
- `http.bodyParsers.json.enabled: false` turns off JSON bodies and `@RawBody()`; `http.bodyParsers.cookies.enabled: false` turns off `req.cookies` and `@Cookie()`.

## Best practices

- Await `server.start()` so a busy port fails the boot instead of an unhandled rejection.
- Call `server.stop()` (or dispose the container) on `SIGTERM`; set `http.shutdownTimeout` below your orchestrator's kill timeout.
- Subscribe to `http.server.listening` to report readiness instead of polling the port.
- Behind a reverse proxy on the same machine, set `http.host: '127.0.0.1'` so the app is reachable only through the proxy, not from the LAN.

## Patterns and antipatterns

```ts
// Don't: Express settings added after start() apply to nothing already routed,
// and Express's own 'trust proxy' makes req.ip trust a client-set X-Forwarded-For.
const server = await DI.resolve(HttpServer);
await server.start();
(server as any).Express.set('trust proxy', true);

// Do: subclass HttpServer for Express settings, and use http.trustProxy for the client address.
DI.register(TunedHttpServer).as(HttpServer);
```

## Examples

### Report readiness and stop on SIGTERM

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer, LifecycleState } from '@spinajs/http';
import { Log } from '@spinajs/log';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  DI.on('http.server.listening', () => console.log('ready'));
  DI.on('http.server.closed', () => console.log('drained'));

  const server = await DI.resolve(HttpServer);
  await server.start();

  process.once('SIGTERM', async () => {
    await server.stop();
    console.log(server.State === LifecycleState.Closed);
    // process.exit() drops what a log target still buffers
    await Log.flushAll();
    process.exit(0);
  });
}

void main();
```

## Related

- [Controllers and routing](02-controllers-and-routing.md): what the controllers router contains.
- [Server middlewares](15-server-middlewares.md): their hooks, `Order` and the request timeline. Compression is the `Compression` server middleware (`http.compression.*`); the default `http.middlewares` hold none.
- [Responses](10-responses.md): `http.AcceptHeaders` and `http.FatalTemplate` in use.
- [`@spinajs/configuration`](../configuration/README.md): config files, schemas and defaults.
- [`@spinajs/fs`](../fs/README.md): the file providers the server and responses read.
