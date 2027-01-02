---
area: http
paths:
  - 'packages/http/src/middlewares/**'
  - 'packages/http/src/reply-pipeline.ts'
  - 'packages/http/src/around.ts'
  - 'packages/http/src/server.ts'
  - 'packages/http/src/server-middlewares.ts'
  - 'packages/http/src/global-route-middlewares.ts'
  - 'packages/http/src/default-middlewares.ts'
imports:
  - '@spinajs/http'
symbols:
  - BaseController
  - Middleware
  - RouteMiddleware
  - ServerMiddleware
  - AsyncLocalStorage
  - sendReply
  - CacheControl
  - NoStore
  - Paged
  - AccessLog
  - RouteIndex
  - setHeader
---

# HTTP reviewer: middlewares

Covers route middlewares, around middlewares, the shipped ones and server middlewares. The server, its configuration, request
storage and logged values are in `server.md`; policies, CORS and CSRF in `guards.md`; the client address in `client-and-bots.md`;
rate limits, `@Idempotent`, deadlines, maintenance and the concurrency limit in `limits.md`; response classes in `responses.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, when the pull request changes `packages/http`
- `.claude/skills/using-http/SKILL.md`, "Rules"
- route middleware: `docs/http/14-route-middlewares.md`, and `docs/http/34-around-middlewares.md` for `onAround`
- shipped route middlewares: `docs/http/33-built-in-route-middlewares.md`
- server middleware: `docs/http/15-server-middlewares.md`
- a route with `@ResponseCache`: `docs/cache-http/README.md`

## Route middlewares

### HTTP-ROUTEMW-01 (block): the job uses the mechanism that is made for it

**Why:** A check in the wrong place runs on too few requests, or runs before the caller is known. A wrapper function
around actions is code that the framework already has.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| Policy (`@Policy`) | The answer is only "may go on" or "refused" | Changing the reply, work after the action |
| Argument decorator | The action needs a value taken from the request | Work with no value for the action |
| `@Middleware(Type, ...options)` on a route or controller | Work before, on the reply or after the named routes | Requests that match no route, static files |
| `http.routes.middlewares` | The same route middleware on every route of the application | 404 answers, static files, one controller |
| `RouteMiddleware` with `onAround` | One scope must stay open around the whole route: a context, a slot | Work that `onBefore` and `onAfter` can do |
| `ServerMiddleware` | Every request, also unmatched ones and static files; work before routing | A rule for some routes only |
| `@OnError` or the error map | Giving an exception its status and body | Headers on a normal reply |

**Find:** Take every new class that extends `RouteMiddleware` or `ServerMiddleware`, and every helper that several
actions call first or last. Name what it does: refuses, gives a value, changes the reply, watches, or keeps a scope open.
Find that line in the table.
**Break:**
- A route middleware whose `onBefore` only throws `Forbidden` or `AuthenticationFailed`, and does nothing else.
- A middleware that stores a value which one action then reads, with no other reader.
- Two or more actions that set the same header, or time themselves, by hand.
- A server middleware that compares `req.path` with a list of routes, when those routes could carry a decorator.
- `@Middleware(X)` repeated on every controller of an application, in place of `http.routes.middlewares`.
**Not a break:** a middleware that refuses and also writes the reply or a log; a server middleware with a path list for
requests that must be answered before routing, such as maintenance; a header whose value comes from the result of the action, such
as `Location`.
**Source:** `docs/http/14-route-middlewares.md`, "How it works", "Global route middlewares";
`docs/http/15-server-middlewares.md`, "How it works"; `docs/http/recipes/03-guard-routes-with-policies-and-middlewares.md`.

### HTTP-ROUTEMW-02 (block): a shipped middleware does the job when there is one

**Why:** The shipped ones also write the API documents, join `Vary` and work on error replies and replays. A copy does
part of this, and the two then differ.
**Choices:**

| Need | Use |
| --- | --- |
| Refuse a request by its `Accept` or `Content-Type` | `@Accepts`, `@Consumes` |
| `Cache-Control` and `Vary` | `CacheControl`; for an answer that holds a secret `NoStore`, or `NO_STORE` in the response headers |
| Keep the reply on the server | `@ResponseCache` of `@spinajs/cache-http` |
| `Link`, `X-Total-Count`, `Content-Range` of a list | The reply `PagedOk` or `CursorOk`; `@Paged()` documents the headers |
| Announce the end of a route | `@Deprecated({ since, sunset, link })` |
| Time a route, or change when it counts as slow | `RouteTiming`, `@SlowThreshold` |
| Send a reply uncompressed | `@NoCompression` |
| Record who did what | `@Audit` of `@spinajs/audit-http` |
| Access log, request id, `Server-Timing`, compression | The server middlewares of the package, set by configuration |

**Find:** Look in changed code for `setHeader(` and for `Headers:` in response options with the names `Cache-Control`,
`Vary`, `Link`, `X-Total-Count`, `Deprecation`, `Sunset`, `X-Request-Id`, `Server-Timing`, for a read of `content-type` or
`accept`, and for a duration written to a log. Compare each with the table.
**Break:**
- One of these headers is set by hand on a route, and the table has an entry for it.
- A new middleware class with the same job as one in the table.
- `@Paged()` on a controller class: every route of it then documents the headers, also create and delete.
- `@Paged()` on a route that returns neither `PagedOk` nor `CursorOk`: it sets no header itself. A route with `CursorOk` needs
  `@Paged({ by: 'cursor' })`.
**Not a break:** `{ Headers: [NO_STORE] }` or another `Cache-Control` in the options of one response, when only that answer
of the route needs it; `Link` for something that is not a page of a list.
**Source:** `docs/http/33-built-in-route-middlewares.md`; `docs/audit-http/01-audit.md`.

    @Get('/')                                                                       // bad
    public async list(@Query() offset: number = 0) {
      return new Ok(rows, { Headers: [{ Name: 'X-Total-Count', Value: String(total) }] });
    }

    @Get('/')                                                                       // good
    @Paged()
    public async list(@Query() offset: number = 0) {
      return new PagedOk(rows, { total, offset, limit, links: offsetLinks() });
    }

### HTTP-ROUTEMW-03 (block): a middleware with options has `@NewInstance()`

**Why:** Without it the container keeps one instance for all routes. The options of the first route then apply to every
other route, and nothing reports it.
**Find:** For each class that extends `RouteMiddleware`, look at its constructor parameters and at the fields that
`onRegister` or `isEnabled` fill. Then look at the decorators of the class.
**Break:**
- The constructor takes an option, and the class has no `@NewInstance()`.
- `onRegister(route, ...)` stores something about the route on `this`, and the class has no `@NewInstance()`.
- The class is used with two different sets of options in the change, and is a singleton.
**Not a break:** a middleware without constructor parameters and without a field per route; a singleton that keeps a `Map`
keyed by route.
**Lint covers:** `no-service-constructor-arguments` sees a class with `@Injectable` or `@Singleton`. It does not see a
class that only extends `RouteMiddleware`.
**Source:** `docs/http/14-route-middlewares.md`, "Important behaviour"; `.claude/skills/using-http/SKILL.md`, "Rules".

    export class Feature extends RouteMiddleware {          // bad: every route gets the flag of the first one
      constructor(protected Flag: string) { super(); }
    }

    @NewInstance()
    export class Feature extends RouteMiddleware {          // good
      constructor(protected Flag: string) { super(); }
    }

### HTTP-ROUTEMW-04 (block): state of one request is on the request, not on the middleware

**Why:** One instance serves all requests of its routes at the same time. A value on `this` is overwritten by the next
request, so one caller gets the timing, user or data of another.
**Find:** In every class that extends `RouteMiddleware` or `ServerMiddleware`, search the hooks (`onBefore`, `onAfter`,
`onFinish`, `onAround`) for an assignment to a field of `this`, or a change of a `Map`, `Set` or array on `this`.
**Break:**
- `this.started = ...` in `onBefore`, read in `onAfter` or `onFinish`.
- `this.user`, `this.body` or another value of the request kept on a field.
- A `Map` on `this` keyed by request id, without a delete on every path.
**Not a break:** a counter for the whole process, such as a number of requests in flight; a cached configuration value; a
local variable inside `onAround`.
**Source:** `docs/http/14-route-middlewares.md`, "Important behaviour", "Patterns and antipatterns";
`docs/http/34-around-middlewares.md`, "State between stages".

    public onBefore() { this.started = performance.now(); }                     // bad: shared by all requests
    public onBefore(ctx) { ctx.storage.exportStarted = performance.now(); }     // good: typed field, HTTP-STORAGE-01

### HTTP-ROUTEMW-05 (block): each hook does the work that fits when it runs

**Why:** The hooks run at different times and on more replies than the author expects. A success step that runs on an
error reply records a sale that failed.
**Choices:**

| Hook | Runs | Use for |
| --- | --- | --- |
| `isEnabled(route, controller)` | Once per route, at startup | A configuration switch |
| `onRegister(route, path, controller)` | Once per route, at startup | Checking options; a throw stops the start |
| `onBefore(ctx)` | Before the arguments and the action | A check, or an answer by returning a `Response` |
| `onAfter(ctx)` | On every reply of the framework, also error replies and replays | Headers, data of the reply |
| `onFinish(ctx)` | Once, after the reply was sent or the client left | Logs, metrics, cleanup |

**Find:** For each hook in the change, ask what it does on a request that failed (`ctx.error` is set), on a replay, and when
the client left (`ctx.aborted`). For `isEnabled`, check that it reads nothing about a request.
**Break:**
- `isEnabled` depends on the caller, the time or another value that changes after startup.
- A method has a name that is no hook, such as `onResponse`, or takes `(req, res)` in place of the context: nobody calls it, or it
  reads fields that are not there.
- `onAfter` records a success or changes `ctx.response.data`, with no early return when `ctx.error !== undefined`.
- `onAfter` is the only place that releases a resource: it does not run when the action wrote `res` itself.
- `onBefore` opens a resource and can throw after that. The middleware then does not count as entered, so its own `onAfter` and
  `onFinish` never run.
- `onFinish` waits for `ctx.settled` with no time limit: it may never resolve.
- `onBefore` returns a value that is not a `Response`: the request ends with a 500.
- A wrong option is found in `onBefore`, on a request, when `onRegister` could stop the start.
**Not a break:** an `onAfter` that sets a header on every reply on purpose.
**Source:** `docs/http/14-route-middlewares.md`, "Hooks", "Error replies", "Answering in `onBefore`", "`onRegister`",
"Replies the framework does not send", "Entered middlewares".

### HTTP-ROUTEMW-06 (block): `Stage` fits what the middleware needs to see

**Why:** A `'beforePolicy'` middleware runs for callers that the policies then refuse. Work it does for a caller is done
before anybody checked the caller.
**Choices:**

| `Stage` | Sees | Does not fit |
| --- | --- | --- |
| `'beforePolicy'` | Refusals of policies, and replays that are answered before the policies | Trusting the principal, changing data |
| `'outer'` | Allowed requests, around all `'inner'` ones | Refusals |
| `'inner'` (default) | Allowed requests, closest to the action | Refusals |

**Find:** Read `Stage` of each new middleware, or note that it is missing. For `'beforePolicy'` read all it does in
`onBefore`. For a log, audit or metric, ask if it must see refused requests.
**Break:**
- `onBefore` of a `'beforePolicy'` middleware writes to the database, sends something or loads data for the caller.
- A `'beforePolicy'` middleware takes a decision from `storage.AuthnPrincipal` as if the access check had passed.
- An audit or refusal counter without `Stage`, so it never sees a 401 or 403.
- Two middlewares where one needs the result of the other, and the order is not given by stage or position. Inside a stage
  the order is global, controller, route, and decorators run from the bottom up.
**Not a break:** an audit, log or metric that a `'beforePolicy'` middleware writes in `onAfter` or `onFinish`.
**Source:** `docs/http/14-route-middlewares.md`, "Stage"; `packages/http/CLAUDE.md`, "Invariants".

### HTTP-ROUTEMW-07 (block): `onAround` calls `proceed` once, or answers before it ends

**Why:** A wrapper that neither goes on nor answers ends the request with a 500. One that swallows errors hides a failed
action.
**Find:** In each `onAround`, follow every path to its end: `proceed()` resolved, `proceed()` threw, `proceed()` not
called. Check the release of what it opened on all three.
**Break:**
- A path that does not call `proceed()` and does not `await sendReply(req, res, response)`.
- `proceed()` called twice, for example as a retry.
- A `catch` around `proceed()` that does not rethrow errors other than `RouteClientGone`.
- A resource opened before `proceed()` and released without `finally`.
- The answer written with `res.json()`, `res.send()` or `res.end()`: the `onAfter` hooks are skipped.
- `RouteClientGone` with `beforeRoute: false` treated as "the action did not run". Its result is unknown.
- `onAround` used only to set a header. `onBefore` and `onAfter` do that.
**Not a break:** `proceedUnlessGone(proceed)` instead of a `catch` of `RouteClientGone`; `onAround` that measures time, as the docs
show it.
**Source:** `docs/http/34-around-middlewares.md`, "How it works"; `docs/http/14-route-middlewares.md`, "Hooks".

### HTTP-ROUTEMW-08 (block): a hook that changes the body is right on a replay too

**Why:** `@Idempotent` and `@ResponseCache` send a stored reply through the same `onAfter` hooks. A hook that wraps the data
wraps it a second time, and the client gets another shape on a retry than on the first call.
**Find:** Take each `onAfter` that changes `ctx.response.data` or replaces `ctx.response`. Ask if a second run on its own
result changes the result again. Ask if it can meet a route with `@Idempotent` or `@ResponseCache`.
**Break:**
- The hook wraps or converts the data, and does not return early for `ctx.response instanceof ReplayedResponse`.
- The hook removes fields that the caller may not see, and it does return early on a replay. A filter must run each time.
- The hook reads `ctx.response.data` as a finished object without `await`: the value may be a promise, or `null` for a file
  or a stream.
**Not a break:** a hook that only sets headers; a filter that gives the same result when it runs twice.
**Source:** `docs/http/14-route-middlewares.md`, "Reading and changing the reply"; `docs/http/34-around-middlewares.md`,
"Idempotent replays"; `docs/cache-http/README.md`.

    public async onAfter(ctx) {
      if (ctx.error !== undefined || ctx.response instanceof ReplayedResponse) return;     // good: wrapped once
      ctx.response.data = { data: await ctx.response.data, version: 2 };
    }

### HTTP-ROUTEMW-09 (block): a middleware that shapes a reply per caller says so

**Why:** A shared reply cache stores the first answer and gives it to everybody. Without the mark the cache cannot know that
the answer belongs to one person.
**Find:** For each middleware that changes the body by the principal, role, tenant, language or a storage value, look for
`public static readonly PerPrincipalReply = true`. The decorator order and the key of one cached route are in `HTTP-FLOW-07`.
**Break:**
- The body depends on the principal, and the class has no static `PerPrincipalReply = true`.
- `PerPrincipalReply` is not static, is computed, or is set to `false` in a subclass.
- The body depends on a storage value that is not the principal, and no `ResponseCacheKeyPart` adds that value to the key.
- A **server** middleware changes the body for the caller. The cache does not read the mark there, so a shared route stores the
  answer of the first caller. Use a route middleware.
**Not a break:** a header that depends on the caller, when the body does not.
**Source:** `docs/http/14-route-middlewares.md`, "A reply shaped per principal"; `docs/cache-http/README.md`;
`.claude/skills/using-cache/SKILL.md`, "Rules".

### HTTP-ROUTEMW-10 (block): a service that reads the request store is called inside that store

**Why:** `onBefore` and `onAround` of a route middleware, and all hooks of a server middleware, run outside the
`AsyncLocalStorage` context. A service called there finds no tenant and no principal. A cache then writes one entry for all
tenants.
**Find:** In those hooks, list the calls to services. For each one, check if it reads `AsyncLocalStorage`, a principal, a
tenant, or uses a cache, a repository or a log context that does.
**Break:**
- Such a service is called directly from `onBefore`, `onAround` or a server hook.
- `getStore()` is read in one of these hooks, in place of `ctx.storage`.
**Not a break:** a call inside `DI.resolve(AsyncLocalStorage).run(ctx.storage, fn)`; a call from `onAfter` or `onFinish` of a
route middleware, which run inside the store; a service that gets the tenant as an argument.
**Source:** `docs/http/14-route-middlewares.md`, "AsyncLocalStorage"; `docs/tenancy-cache/README.md`, "Important behaviour".

    const plan = await this.plans.current();                                                       // bad: no tenant
    const plan = await DI.resolve(AsyncLocalStorage).run(ctx.storage, () => this.plans.current()); // good

### HTTP-ROUTEMW-11 (block): cache headers never let a shared cache keep an answer of one caller

**Why:** A proxy or CDN that keeps the answer gives it to the next caller.
**Find:** For each `CacheControl(...)` and each `Cache-Control` value in the change, check if the answer depends on the
caller (session cookie, principal, tenant) or on a request header.
**Break:**
- `public: true` on a route with `@Access` or `@Policy`, or whose answer differs per caller, and `vary` does not name the header
  that identifies the caller.
- An answer for a signed-in caller known by a cookie, with `CacheControl(n)` and no `private: true`. The middleware goes to
  private by itself only for an `Authorization` header and for cookies set on the reply.
- The answer depends on `Accept-Language` or another request header, and `vary` does not name it.
- An answer with a token, a one-time code or a secret, without `NoStore` or `NO_STORE`.
- A hook that writes `res.setHeader('Vary', ...)`. It replaces what CORS and others have put there. Use
  `appendVary(res, ctx.response, [...])`.
**Not a break:** the same file or catalogue for every caller, with `public: true` on a route without an access rule; an
answer that keeps the `no-store` which `@spinajs/authn-http` sets for a signed-in caller.
**Lint covers:** nothing fails. The doctor only warns (`CACHE001`, `CACHE004`).
**Source:** `docs/http/33-built-in-route-middlewares.md`, "`CacheControl` and `NoStore`".

### HTTP-ROUTEMW-12 (fix): a middleware documents the answers and headers it adds

**Why:** Generated clients read the API document. A 412 or a required header that is missing there surprises every client.
**Find:** For each new `RouteMiddleware`, list the statuses it can answer, the request headers it reads and the response
headers it sets. Compare them with its `documentation(route)`. For a new decorator in a framework package, look for its name
in `FACTORY_MIDDLEWARES`.
**Break:**
- The middleware answers in place of the route, reads a header that the client must send, or sets one that the client is meant to
  read, and has no `documentation()`.
- A new decorator of a framework package mounts a middleware, and `FACTORY_MIDDLEWARES` in
  `packages/compiler/src/extractors/policies.ts` does not name it.
**Not a break:** a middleware that only logs or measures; an entry in `FACTORY_MIDDLEWARES` that a named later pull request adds.
**Source:** `docs/http/14-route-middlewares.md`, "In API documents"; `packages/http/CLAUDE.md`, "Where a change reaches
further".

## Server middlewares

### HTTP-SERVERMW-01 (block): `Order` is set, and later than what the middleware reads

**Why:** Too early, `req.body`, the cookies or the user are not there yet and the check passes or fails for everybody. Too
late, static files and parsers have answered already.
**Choices:**

| Needs or does | `Order` |
| --- | --- |
| Cookies (parsed at 0.5) | Above 0.5 |
| `storage.requestId`, `storage.realIp` (set at 1) | Above 1 |
| Refuse before work is done on the request | Below 3.5, where bodies are parsed |
| `req.body` (parsed at 3.5) | Above 3.5 |
| See or refuse requests for static files (served at 4.5) | Below 4.5 |
| Its refusal must be in the access log (starts at 2) | Above 2 |
| `storage.AuthnPrincipal` (set at 5), `storage.Principal` (set at 10) | Above 5, above 10 |

**Find:** Read the constructor of each new `ServerMiddleware` and the fields of `req` and `ctx.storage` that its hooks read.
Compare with the table.
**Break:**
- `Order` is not set, and a hook reads one of the values in the table. The default is 0, before all of them.
- `Order` is set in a hook: the middlewares are sorted once, when the server is resolved.
- A hook reads `ctx.storage.AuthnPrincipal` at an order of 5 or lower, or `ctx.storage.Principal` at 10 or lower.
- A hook reads `req.body` at an order of 3.5 or lower.
- A rule that must cover static files has an order above 4.5.
- A new guard refuses requests at an order of 2 or lower: no access log line says so.
**Not a break:** `Order` set in `resolve()` from a configuration value; an answer to a preflight request before CORS.
**Source:** `docs/http/15-server-middlewares.md`, "Request timeline", "Shipped middlewares".

    @Injectable(ServerMiddleware)
    export class PlanGate extends ServerMiddleware {
      constructor() {
        super();
        this.Order = 4;      // bad: onBefore reads ctx.storage.Principal
        this.Order = 10.5;   // good
      }
    }

### HTTP-SERVERMW-02 (block): a server middleware is registered so that it runs

**Why:** A class that is not registered, or not loaded in time, is skipped without an error. A guard then does not guard.
**Find:** Check the decorators of the class, and that a file the application loads before `HttpServer` is resolved imports
it. Read `isEnabled()` and every read of configuration in the hooks.
**Break:**
- The class has no `@Injectable(ServerMiddleware)`, and nothing registers it with `DI.register(X).as(ServerMiddleware)` or under the
  class it replaces.
- The class has `@NewInstance()`: the server never runs it.
- No entry file imports the module, or it is imported after `DI.resolve(HttpServer)`.
- Options are parsed or checked on every request. That belongs in `isEnabled()` or `resolve()`, so that a wrong value stops the
  start.
- A middleware that is switched off still runs and returns early, when `isEnabled()` could return `false`.
**Not a break:** a hook that reads a field with `@Config`.
**Source:** `docs/http/15-server-middlewares.md`, "`ServerMiddleware`: custom implementation", "Important behaviour".

### HTTP-SERVERMW-03 (block): a server middleware answers and sets headers through its hooks

**Why:** An answer that is written to `res` skips the headers, logs and hooks of the others.
**Find:** In server middlewares look for `res.json`, `res.send`, `res.end`, `res.status(...)`, a replaced `res.end` or
`res.writeHead`, `before(` and `after(`.
**Break:**
- The answer is written to `res` instead of a returned `Response` or a thrown exception.
- `res.end` or `res.writeHead` is replaced to add a header or to measure time. Use `onAfter` and `onFinish`.
- `before()` or `after()` is defined: the start fails.
- A header that static files need too is set in `onAfter`. Set it in `onBefore`.
- An Express handler of a third party that can refuse a request is added to `http.middlewares`. Its refusal there has no request id,
  no CORS headers and no access log line. Return it from `handler()` of a server middleware with an `Order` above 2.
**Not a break:** a handler in `http.middlewares` that only sets headers.
**Source:** `docs/http/15-server-middlewares.md`, "Hooks", "Entered middlewares", "Best practices".

### HTTP-SERVERMW-04 (block): a shipped server middleware is replaced by a subclass

**Why:** A second middleware with the same job runs beside the first one. A subclass that drops the parent's work loses the
request id or the limit.
**Find:** For each class that extends a server middleware of `@spinajs/http`, read its registration and every hook it
overrides. For each new middleware, ask if it repeats one that ships.
**Break:**
- The subclass is registered with `@Injectable(ServerMiddleware)`, so both run. It needs `DI.register(Mine).as(Theirs)`.
- `onBefore`, `resolve` or `dispose` is overridden without the call to `super`, for a parent that works there:
  `RequestIdMiddleware`, `ThrottleMiddleware`, `MaintenanceMode`, `ConcurrencyLimit`.
- An own access log to leave out some paths, when `AccessLog.shouldLog(ctx)` can be overridden.
- An own catch-all route for 404, or an own last error handler, in place of `NotFoundMiddleware.reply(req)` or
  `ErrorHandlerMiddleware.reply(error, req)`.
**Source:** `docs/http/15-server-middlewares.md`, "Replacing a shipped middleware", "NotFound and the global error answer".

### HTTP-SERVERMW-05 (block): no security decision uses `ctx.route` before routing

**Why:** In `onBefore` and `onAround` of a server middleware, `ctx.route` is a guess by path. When several routes match, the
one that runs may be another one, and a check is skipped for it.
**Find:** Look for `ctx.route` in server hooks, and read what depends on it.
**Break:** `ctx.route` decides that a request needs no check, no token or no limit.
**Not a break:** a log line or a metric label; a decision on all results of `RouteIndex.matchAll(method, path)`, where the
check is skipped only when every match allows it; `ctx.route` in `onFinish`.
**Source:** `docs/http/15-server-middlewares.md`, "The route before routing".

## Changes inside the package

### HTTP-ROUTEMW-20 (block): the hooks keep their order and their timing

**Why:** The middlewares of every application count on when each hook runs.
**Find:** In a change of `reply-pipeline.ts`, `around.ts` or `packages/http/src/middlewares/**`, compare the order with the tables
"Hooks" of both docs pages. The order of the route chain and the policy gate are in `HTTP-CHAIN-20`.
**Break:**
- `onAfter` or `onFinish` no longer runs in reverse order of entering, route hooks before server hooks.
- `onAfter` of one middleware can run twice for one reply, such as after another `onAfter` threw.
- One `onFinish` waits for another: a slow one then holds back the access log.
- A hook result is always awaited. A server hook without a promise goes on in the same tick.
- Headers that hooks set for a reply that failed go out with the error reply, for example `Cache-Control`.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/14-route-middlewares.md`, "How it works";
`docs/http/15-server-middlewares.md`, "Entered middlewares", "Hooks".

### HTTP-ROUTEMW-21 (block): every reply leaves through the reply pipeline

**Why:** The hooks, replays and contract tests see only what goes through it. A second answer on the same request throws.
**Find:** Look for `res.json`, `res.send`, `res.end` and `res.status` in `packages/http/src` and in packages that answer
requests. After each `await` before an answer, look for the check that nobody has answered.
**Break:**
- A reply is sent without `deliverReply()` or `sendReply()`.
- After an `await` the code answers without `repliedInPlace(res)`.
- After the headers were sent, a failed reply is ended with `res.end()`. The connection must be destroyed.
- `onAfter` or `onFinish` is called for a middleware that the request did not enter.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/14-route-middlewares.md`, "Entered middlewares".

### HTTP-SERVERMW-20 (fix): a new or moved server middleware fits between the shipped ones

**Why:** Applications place their own middlewares by the numbers in the docs. A moved number changes what they see.
**Find:** Compare `Order` of each changed server middleware with the tables "Request timeline" and "Shipped middlewares".
**Break:**
- `Order` of a shipped middleware changes, and the docs page or the changeset does not say it.
- A new middleware has the same number as another one whose order to it matters. Equal numbers run in registration order.
- A new middleware that is off by default does not return `false` from `isEnabled()`.
- The middleware injects `HttpServer`, which resolves the middlewares itself.
- A listener added in `resolve()` is not removed in `dispose()`.
**Source:** `docs/http/15-server-middlewares.md`, "Request timeline", "Shipped middlewares".

## Features without a rule

- `PerfRollup`, `SlowRequestWarning`, `ResponseTime`, `MalformedPathMiddleware`: they run by configuration, and no code of a
  user can misuse them.
- `resolveConfiguredTypes`: for packages with their own list of types in configuration. A wrong name stops the start.
- Name of a global route middleware that does not exist: the doctor reports it (`CFG004`).
- `RouteTiming` and `@NoCompression` on a route that needs neither: a matter of taste.
- `@SlowThreshold` that is missing on a slow route: only the log gets more lines.
