---
area: http
paths:
  - 'packages/http/src/**'
  - 'packages/*http*/src/config/**'
imports:
  - '@spinajs/http'
symbols:
  - HttpServer
  - defaultMiddlewares
  - IActionLocalStoregeContext
  - AsyncLocalStorage
  - RouteMiddleware
  - ServerMiddleware
  - redactUrl
  - redactFields
  - urlPath
  - sensitiveKeyMatcher
  - originalUrl
---

# HTTP reviewer: server, request storage and logged values

Covers the server and its `http.*` configuration, static files, `req.storage`, and values of a request that are logged. Middlewares
are in `middlewares.md`; limits, deadlines and maintenance in `limits.md`; the client address in `client-and-bots.md`, CSRF in
`guards.md`; cookies in `responses.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, when the pull request changes `packages/http`
- server, static files, body parsers: `docs/http/01-http-server.md`
- request storage and tracing: `docs/http/19-request-storage-and-tracing.md`
- a request value in a log line: `docs/http/35-redacting-values-for-logs.md`

## Server and its configuration

### HTTP-SERVER-01 (block): `http.middlewares` keeps the defaults and holds no parser

**Why:** The list replaces the shipped one. Without the defaults the security headers of helmet are gone, and nothing
reports it.
**Find:** Look at each `http.middlewares` in configuration. Look for `express.json`, `express.urlencoded`, `bodyParser`,
`cookieParser`, `helmet(` and `compression(`.
**Break:**
- A list without `...defaultMiddlewares()` and without its own `helmet(...)`.
- Own `helmet(...)` without `referrerPolicy`, or with `no-referrer`, which is the default of helmet. Browsers then send
  `Origin: null` with a form, and the CSRF guard refuses the forms of the application itself. The shipped value is
  `strict-origin-when-cross-origin`.
- A body or cookie parser in the list. It runs before every server middleware: its 400 and 413 have no request id and no CORS
  headers, and `@RawBody()` gets nothing. Use `http.bodyParsers` and `http.bodyLimits`.
- A larger limit for all bodies, when one path needs it. Use an entry `{ path, limit }` in `http.bodyLimits`.
**Source:** `docs/http/01-http-server.md`, "Configuration", "Body and cookie parsers"; `packages/http/CLAUDE.md`,
"Invariants".

    middlewares: [compressionForOldClients()]                            // bad: helmet is gone
    middlewares: [...defaultMiddlewares(), compressionForOldClients()]   // good

### HTTP-SERVER-02 (block): a static folder holds only public files

**Why:** `http.Static` is served at order 4.5, before the user is known. Anybody can download what is in the folder.
**Find:** For each entry of `http.Static`, read `Path` and what writes into that folder.
**Break:**
- `Path` is a folder with uploads, exports, reports, backups or other files that belong to a user.
- `Path` is the root of the project or of a package, so sources and configuration are served.
- `Route` covers the path of a controller: the file wins over the route.
**Not a break:** private files with `http.static.order` above the authentication and an own server middleware that checks
them; a route that returns a file response after its access check.
**Source:** `docs/http/01-http-server.md`, "Static files", "Static entries switched by configuration".

### HTTP-SERVER-03 (fix): Express is changed through a subclass of `HttpServer`

**Why:** A setting made on the instance after the start comes too late for the first requests, and a second server does not
have it.
**Find:** Look for `express()`, `app.set(`, `app.use(`, and for classes that extend `HttpServer`.
**Break:**
- A second Express application beside the server of the framework.
- `app.set('trust proxy', ...)`. Use `http.trustProxy`.
- A subclass whose `resolve()` does not call `super.resolve()` first, or that is registered after `HttpServer` is resolved.
- A subclass for a value that has a key, such as `http.etag`, `http.compression` or `http.ssl`.
**Not a break:** Express used in a test of a single handler.
**Source:** `docs/http/01-http-server.md`, "`HttpServer`: custom implementation", "Configuration".

### HTTP-SERVER-04 (block): the process waits for `start()` and calls `stop()` on a stop signal

**Why:** Without `await` a port in use becomes an unhandled rejection. Without `stop()` a deployment cuts requests that are
running.
**Find:** Read the entry file of the application: the call to `start()`, the handler of `SIGTERM`, and the value of
`http.shutdownTimeout`.
**Break:**
- `server.start()` without `await` or a `catch`.
- A signal handler that calls `process.exit()` without `await server.stop()` or `await DI.dispose()`.
- `http.shutdownTimeout` is equal to or longer than the time the platform waits before it kills the process.
- A wait for "server is ready" by a timer. Use the event `http.server.listening` or the awaited `start()`.
**Not a break:** `onShutdown(() => DI.dispose())` of `@spinajs/util`; `dispose()` stops the server too.
**Lint covers:** `dispose-before-exit` reports a handler that exits without `DI.dispose()` or a flush of the log. A handler that
only flushes the log passes, and the server is not stopped.
**Source:** `docs/http/01-http-server.md`, "Lifecycle", "Events", "Best practices".

## Request storage and tracing

### HTTP-STORAGE-01 (block): a value for the rest of the request is a typed field of `req.storage`

**Why:** A cast hides a wrong name, and the value is then `undefined` for the reader. An own `AsyncLocalStorage` loses the
user, the tenant and the request id.
**Find:** Look for writes to `req.` and `storage.` fields, for `as any` near them, and for `new AsyncLocalStorage`.
**Break:**
- A field on `req` or `req.storage` through `as any` or a local interface with a cast.
- No `declare module '@spinajs/http'` that adds the field to `IActionLocalStoregeContext`.
- The new field is not optional, although requests outside the middleware do not have it.
- `req.storage = ...`, or a second `AsyncLocalStorage` for request values.
**Not a break:** a store for something that is not a request, such as a job; `res.locals` for a value that only one middleware
reads.
**Source:** `docs/http/19-request-storage-and-tracing.md`, "`IActionLocalStoregeContext`: custom fields", "Best practices".

    (req as any).shopId = shop.id;                                                          // bad

    declare module '@spinajs/http' {                                                        // good
      interface IActionLocalStoregeContext { shopId?: number; }
    }
    ctx.storage.shopId = shop.id;

### HTTP-STORAGE-02 (block): ids and timings of a request are used for what they are

**Why:** A client chooses the trace id. A key made from it can be repeated on purpose. Timings in a header tell a stranger how
long a check took.
**Find:** Look for uses of `traceId`, `requestId`, `x-request-id`, `traceparent`, `serverTiming` and `responseTime`.
**Break:**
- The trace id is a key of a cache, a lock, a deduplication or a database row that must be unique.
- The code expects the inbound `x-request-id` in `storage.requestId`. The id is always new.
- `storage.responseTime` is read before the reply is ready.
- A `serverTiming` entry names a secret, a tenant or the result of a security check.
- A request path with ids is used as a span name or a metric label. Use the path of the route.
**Lint covers:** `bounded-names-and-labels` for most span names and labels, `monotonic-duration` for `Date.now()` differences.
**Source:** `docs/http/19-request-storage-and-tracing.md`, "`req.storage` fields", "Important behaviour".

## Values in logs

### HTTP-REDACT-01 (block): a log line holds no raw request URL

**Why:** Paths and queries carry reset tokens, invitation codes and API keys. Everybody who reads the logs can then use them.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| The path of the route, `ctx.path` | Lines about requests, grouping, metrics | A URL that is not a route of this server |
| `urlPath(url)` | A URL whose path holds no secret, the query is not needed | `/reset/<token>` |
| `redactUrl(url)` | The names of the query parameters matter | A secret in the path: the path stays readable |

**Find:** Look at each log call, exception message, audit entry and span attribute for `req.originalUrl`, `req.url`,
`req.path`, `req.query`, or the URL of an outgoing call.
**Break:**
- One of them is logged as it is.
- `req.originalUrl.split('?')[0]` or an own regular expression removes the query.
- `redactUrl` or `urlPath` is used for a route with a token in its path.
**Not a break:** the access log of the package; a URL that the code builds itself and that holds no credential.
**Source:** `docs/http/35-redacting-values-for-logs.md`, "Important behaviour"; `packages/http/CLAUDE.md`, "Invariants".

    this.Log.warn(`Export failed: ${req.originalUrl}`);      // bad
    this.Log.warn(`Export failed: ${ctx.path}`);             // good: http:GET /exports/:id

### HTTP-REDACT-02 (block): a logged body or header set goes through `redactFields` with the right names

**Why:** No logger hides values by itself. A body that is logged whole puts passwords in the log store.
**Find:** Look for log calls, errors and audit entries that take a body, headers, a DTO, a configuration object or the answer
of a partner. Check which fields can hold a credential or personal data.
**Break:**
- The object is logged whole, or through `JSON.stringify`.
- An own loop that replaces values by `***`, in place of `redactFields(value, keys)` or `sensitiveKeyMatcher(keys)`.
- The list of keys misses a secret field of that object, for example `cardNumber` or `refreshToken`.
- A secret inside free text, such as a message of the partner. Only values under a matching key are replaced.
- A short key such as `pin`: names match by part, so `shipping` is hidden too.
**Not a break:** a line with chosen fields that hold no secret, such as an id and a status.
**Source:** `docs/http/35-redacting-values-for-logs.md`, "Log a failed partner call", "Important behaviour";
`.claude/skills/using-log/SKILL.md`, "Rules".

## Changes inside the package

### HTTP-SERVER-20 (block): a new configuration key has its type and its default in the schema

**Why:** A default in the wrong file is lost when an application sets one key of the object.
**Find:** For each new `http.*` key, open `src/schemas/http.configuration.ts`.
**Break:**
- The key has no type or default in the schema, or the default stands only in `src/config/http.ts` although the schema can
  hold it.
- The default is on the object and not on each of its keys.
**Source:** `packages/http/CLAUDE.md`, "Invariants", "Where a change reaches further".

### HTTP-SERVER-21 (block): a heavy parser is loaded on first use, and a request helper is not a public export

**Why:** A static import of `typescript`, `formidable`, `csv` or `fast-xml-parser` slows every start, and the start fails where the
optional package is not installed. An exported helper is public API that cannot be taken back.
**Find:** Look at new imports in files that the package entry reaches, and at new exports of a module that `src/index.ts` exports
with `export *`. Compare the exports with `test/public-exports.test.ts`.
**Break:**
- One of the four parsers is imported outside `src/lazy-modules.ts` without `import type`.
- A new exported function reads or changes the state of a request, and the PR text names no order from the owner.
**Source:** `packages/http/CLAUDE.md`, "Invariants".

### HTTP-REDACT-20 (block): the package logs and echoes no request text

**Why:** The lines of this package appear in the logs of every application.
**Find:** Look at each log call, `detail`, `message` and header value in `packages/http/src` that takes text of the request.
**Break:**
- `req.originalUrl`, `req.url`, a body, or the message of a body parser is logged or sent back.
- A new log line about a request does not use `loggableUrl(req)` or the path of the route.
- A new answer repeats the URL. Only the `Link` header of a list does, through `requestLink()`.
**Source:** `packages/http/CLAUDE.md`, "Invariants".

## Features without a rule

- `Enabled` of an `http.Static` entry that is no boolean: the start fails with a clear error.
- `http.port`, `http.host`, `http.ssl.*`, `http.etag`, `http.compression.*`: values of an application; the configuration schema
  checks them at the start.
- `Server-Timing` on by default: a choice of the operator, described in docs page 19.
- Events `http.server.closing` and `http.server.closed`: subscribers are checked by the area `di`.
