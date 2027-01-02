---
area: http
paths:
  - 'packages/http/src/idempotency/**'
  - 'packages/http/src/middlewares/Throttle.ts'
  - 'packages/http/src/middlewares/RateLimit.ts'
  - 'packages/http/src/middlewares/RequestDeadline.ts'
  - 'packages/http/src/middlewares/MaintenanceMode.ts'
  - 'packages/http/src/middlewares/ConcurrencyLimit.ts'
  - 'packages/*/src/controllers/**'
  - '**/config/http*'
imports:
  - '@spinajs/http'
symbols:
  - BaseController
  - RateLimit
  - RateLimitMiddleware
  - configuredRateLimit
  - rateLimitsSchema
  - rateLimitSchema
  - ThrottleStore
  - ThrottleMiddleware
  - Idempotent
  - IdempotencyScopePart
  - IdempotencyMiddleware
  - Deadline
  - RequestDeadline
  - MaintenanceMode
  - ConcurrencyLimit
  - AllowAnonymous
---

# HTTP reviewer: rate limits, retries, deadlines and load

Covers `@RateLimit` and `http.throttle`, `@Idempotent`, request deadlines and their abort signal, maintenance mode and the
concurrency limit. Own middlewares and their order are in `middlewares.md`; policies in `guards.md`, bot checks and the client
address in `client-and-bots.md`; response classes in `responses.md`. The stores of `@spinajs/idempotency` belong to that package.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, when the pull request changes `packages/http`.
- `.claude/skills/using-http/SKILL.md`, "Rules".
- Rate limit: `docs/http/18-throttling.md`, `docs/http/recipes/06-rate-limit-routes.md`. Sign-in routes:
  `docs/authn-http/25-rate-limits.md`.
- `@Idempotent`: `docs/http/26-idempotency.md`, `docs/http/recipes/07-make-create-safe-to-retry.md`.
- Deadline: `docs/http/29-request-deadlines.md`.
- Maintenance: `docs/http/27-maintenance-mode.md`. Concurrency limit: `docs/http/28-concurrency-limit.md`. Both together:
  `docs/http/recipes/08-stay-responsive-under-load.md`.

## Rate limits

### HTTP-THROTTLE-01 (block): an open route that checks a secret, sends something or costs money has a limit

**Why:** Without a limit one client can guess codes, send thousands of mails in the name of the application, or use up a paid
API.
**Find:** List the new and changed routes that an anonymous caller can reach: no `@Policy` and no `@Access`, or
`@AllowAnonymous`. Read what the action does. Look for `@RateLimit` on the route or its controller, a rule in
`http.throttle.rules`, and a global `RateLimitMiddleware`.
**Break:** no limit covers the route, and the action does one of these:
- compares a password, a code, a token or an answer that a client can guess;
- sends a mail, an SMS or a push message;
- creates an account, a file or a job;
- calls an API that is paid per call, or runs a report or a search that takes seconds;
- stores or computes something for each call before the caller is proved. A webhook needs a limit, or
  `@RateLimit({ config: false })` that shows the choice.

Also a break: a signed-in route that calls a paid API or runs for seconds, without a limit `by: 'principal'`.
**Not a break:** a webhook that checks a signature and has `@RateLimit({ config: false })`; a route of `@spinajs/authn-http` or
`@spinajs/authn-oidc`, which ship limits of their own.
**Source:** `docs/http/18-throttling.md`, "Best practices"; `docs/http/recipes/06-rate-limit-routes.md`, "When to use".

### HTTP-THROTTLE-02 (block): the limit uses the mechanism that fits its reach

**Why:** A path rule stops working when the route moves. A counter of its own in a controller counts in one process, does not
join the API documents and grows without an end.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `@RateLimit(limit, windowSeconds, by?)` | One route or controller, numbers of the application itself | Routes of a package that the application must tune |
| `@RateLimit({ config, default, ... })` | One route of a package | Several routes: use the factory |
| `configuredRateLimit(root, defaults)` with `rateLimitsSchema` | A package with several limited routes | One route of an application |
| `http.throttle.rules` | A coarse limit on a whole path prefix, before sessions and routing; probes of unknown paths | A limit of one route |
| `RateLimitMiddleware` in `http.routes.middlewares` | A floor for all routes. A route with its own `@RateLimit` drops it | A limit that adds to the one of the route |
| `http.concurrency` | The load of the whole process | One greedy client |
| Login throttle of `@spinajs/authn` | Guessing the password of one account from many addresses | Limits of other routes |

**Find:** Look for `@RateLimit`, for `http.throttle` in configuration, and for own counters: a `Map` or a cache entry that is
increased per address or user, or a 429 that the code builds itself.
**Break:**
- An own counter, or an own class for a 429, in a controller, policy or middleware.
- A rule in `http.throttle.rules` for exactly one route of the same application.
- A package writes `http.throttle.rules`, which belong to the application.
- A package ships fixed numbers on a public route, so the application cannot change them.
**Not a break:** `Throttle` of `@spinajs/util` for work that is not a request; a path rule for a route of another package, or one
that must refuse before the session is loaded, also beside the `@RateLimit` of the route.
**Source:** `docs/http/18-throttling.md`, "Per-route limits: `@RateLimit`", "Configured limits of a package", "Rate limits
for the authn routes".

    if (++this.attempts[ip] > 5) return tooManyRequests();         // bad: own counter, one process, never cleaned

    @Post('code')                                                  // good: a burst and a sustained limit
    @RateLimit(5, 60)
    @RateLimit(20, 3600)
    public async code(@Body() body: CodeDto) { ... }

### HTTP-THROTTLE-03 (block): the limit counts the right client

**Why:** Counted by address, one office behind a NAT shares the limit of a signed-in route. Counted per tenant, a guesser gets
a new budget in every tenant.
**Choices:**

| Setting | Fits | Does not fit |
| --- | --- | --- |
| `by: 'ip'` (default) | Anonymous routes | Expensive routes for signed-in users |
| `by: 'principal'` | Signed-in routes; an anonymous caller is counted by address | A route without authentication |
| `by: 'tenant'` | A budget of the whole customer, such as exports | Protecting one user of the tenant from another |
| `shared: true` | A thing that all tenants share, such as sign-in to accounts that are not per tenant | A budget per tenant |

**Find:** For each limit, ask who pays for the action and who can repeat it. With `@spinajs/tenancy-http` in the application,
check limits on sign-in and codes for `shared: true`.
**Break:**
- A signed-in, expensive route with the default `by`.
- A limit on guessing a secret of an account that all tenants share, without `shared: true`, in an application with tenants.
- Such a limit is listed in `tenancy.config.overridable`: a tenant can then raise it or turn it off.
- An application that runs behind a proxy gets its first limit by address, and `http.trustProxy` is not set. All clients then
  share one counter.
**Source:** `docs/http/18-throttling.md`, "Scope parts and `by: 'tenant'`", "Important behaviour", "Best practices".

### HTTP-THROTTLE-04 (block): a `key` of a limit comes from state that the server has checked

**Why:** A client that chooses the key gets a new counter with every new value, so there is no limit. The key is stored in
clear text, so a mail address or token is readable in the store.
**Find:** Read the function in `key:` of each `@RateLimit`. Follow the value back to where it enters the request.
**Break:**
- The function reads `req.headers`, `req.body`, `req.query` or `req.cookies`.
- The value is a secret, and the key holds it in clear. SHA-256 is enough for a random token. A mail address or a login name can be
  guessed from its hash, so it needs `createHmac` with a secret of the server.
- The route has only the limit with `key`, and no second one by address for requests where the key is `undefined`.
**Not a break:** a value that a policy or server middleware looked up and put on `req.storage` or `res.locals`.
**Source:** `docs/http/18-throttling.md`, "The options form: configured limits, `answer`, `headers`, `key`".

    @RateLimit({ limit: 5, windowSeconds: 300, key: ({ req }) => String(req.headers['x-device']) })   // bad

    @RateLimit({ limit: 5, windowSeconds: 300, key: ({ storage }) => storage.pendingSignInHash })     // good
    @RateLimit(30, 300)

### HTTP-THROTTLE-05 (fix): a limit on a credential route does not show that it is there

**Why:** An answer of its own tells a guesser that his tries no longer count, so he knows when to change the address. It does not
show if the account exists: the limit counts addresses.
**Find:** For limits on sign-in, password reset, code and token routes, compare the refused answer of the limit with the answer
for a wrong credential: status, code and headers.
**Break:**
- The route gives the same refusal (401, 400 or 404) for each failed try, and the limit answers the default 429. It needs an
  `answer`. A voucher code counts as a credential here when whoever knows it can use it.
- `headers: true`, also on a path rule that covers the route, or no `headers: false` on a limit that the application can configure.
- In a package, a status other than 429 in `answer` that no other answer of the route documents, and no `documentedAnswer(...)`
  around it.
**Not a break:** a default 429 on a route that is not about credentials, or that sends a code and answers the same for everybody;
`X-RateLimit-*` on an API whose clients pace themselves by them.
**Source:** `docs/http/18-throttling.md`, "Opting in to the rate-limit headers", "In API documents";
`docs/authn-http/25-rate-limits.md`.

### HTTP-THROTTLE-06 (block): limits of a package can be changed, and "off" is `false`

**Why:** `{ limit: 0 }` reads like "no limit", but it refuses every request. A limit without a schema takes a wrong number
without an error.
**Find:** In packages that ship routes, read the table of defaults, the schema and the decorator. In configuration, look for
`limit: 0` and for `validation.strict`.
**Break:**
- `limit: 0` is meant as "no limit". Write `false` in configuration, or `@RateLimit({ config: false })` in code.
- `configuredRateLimit` without a schema from `rateLimitsSchema` on the same table.
- The schema is not registered with `registerConfigurationSchemaAtImport` at the top level of its module.
- `{ headers: false }` is passed to only one of the two helpers.
- `validation.strict: true`: it drops the strict check of `http.rateLimit.`. Use `{ idPrefixes: [], ajvStrict: true }`.
- The docs or a comment say that new numbers apply without a restart. They are read when the route is mounted. Only under a root key
  that is branched, for example per tenant, they are read for each request.
**Source:** `docs/http/18-throttling.md`, "Configured limits of a package", "Per-route limits: `@RateLimit`".

### HTTP-THROTTLE-07 (block): path rules match what the server really serves, the special ones first

**Why:** The first rule that matches wins. A broad rule on top, or a path without the prefix, leaves the sensitive route without
its limit and without a warning.
**Find:** For each entry of `http.throttle.rules`, build the full path of the route: `http.controllers.route.prefix`, the
configured base path, the path of the method. Compare with the entries above it.
**Break:**
- A broad path stands above a more special one.
- The path misses the prefix, or names the default path of a controller that configuration has moved.
- `rules` without `enabled: true`, or `enabled: true` without rules: both do nothing.
**Source:** `docs/http/18-throttling.md`, "Rules match the resolved path", "Patterns and antipatterns".

### HTTP-THROTTLE-08 (block): an own `ThrottleStore` is atomic, lets keys expire and fails closed

**Why:** With a read followed by a write, parallel requests count as one. A caught store error opens the route to everybody when
the store is down.
**Find:** Read `increment` of each class that extends `ThrottleStore`, and its registration. For a deployment with several
processes, look for a shared store.
**Break:**
- The count is read and written back in two steps, not with one atomic operation.
- A key can stay without an expiry when the process dies between two commands.
- `increment` catches an error and returns a count of zero.
- `count` does not include the current hit, or `resetAt` is not in epoch milliseconds.
- The store is registered after `HttpServer` is resolved, or not with `@Injectable(ThrottleStore)` or
  `DI.register(Mine).as(ThrottleStore)`.
- The pull request says that the limit holds for all instances, and the store is `MemoryThrottleStore`.
**Source:** `docs/http/18-throttling.md`, "`ThrottleStore`: custom implementation", "Important behaviour".

## Retries with an idempotency key

### HTTP-IDEMPOTENCY-01 (block): a create or payment that clients retry uses `@Idempotent`

**Why:** A client whose connection broke sends the request again. Without a key the order is placed or the card is charged twice.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `@Idempotent({ required: true })` | A repeat costs money or cannot be undone | Clients that cannot send a header |
| `@Idempotent()` | Clients may send a key, and a repeat is only annoying | A payment: a client without a key has no protection |
| `IdempotencyService.run` of `@spinajs/idempotency` | Work that is not a request, such as a job or an import row | A route |
| Unique index on a natural key | The data has one, such as an invoice number | The client needs the same reply again |
| `PUT` or `DELETE` that sets a state | A repeat gives the same state | An action that adds something on each call |

**Find:** Take each new `POST` that creates, pays, books or sends. Look for `@Idempotent`, for a unique key in the model, or for
an own check of a request id.
**Break:**
- A route that charges, books or transfers, with none of them.
- `@Idempotent()` without `required: true` on such a route.
- An own table or cache of request ids for a route.
- A cache entry used as "already done" for a payment.
**Not a break:** a create route for internal use, where a second row is visible and can be deleted.
**Source:** `docs/http/26-idempotency.md`, "Options", "Guarantees"; `docs/http/recipes/07-make-create-safe-to-retry.md`,
"When to use"; `docs/idempotency/README.md`, "Running a call".

### HTTP-IDEMPOTENCY-02 (block): the options fit the body and the callers

**Why:** Looser options answer a different request with the reply of an old one. The client believes that the second order was
placed.
**Find:** Read the options of each `@Idempotent`, the content types of the route, and if anonymous callers can reach it.
**Break:**
- `fingerprint: 'none'` on a route whose body decides what happens.
- `@Idempotent` on a route with uploads or a raw body, without a hash of the content in the URL or another check. Bodies that no
  parser read are compared only by type and length.
- `sharedScope: 'any'` on an anonymous route whose clients can send a short or guessable key.
- A `ttl` shorter than the time in which the clients of the route retry, or a long one on a route where a withdrawn right must
  count at once.
**Source:** `docs/http/26-idempotency.md`, "Options", "Shared scopes", "Why the policies may be skipped".

### HTTP-IDEMPOTENCY-03 (block): the reply of the route can be stored and sent again

**Why:** Only a JSON reply with a 2xx or 4xx status is stored. For any other reply the key is released, and a retry runs the
action again, which is what the author wanted to prevent.
**Find:** Read every `return` of an action with `@Idempotent`, and the headers and cookies that it sets.
**Break:**
- The action returns a file, a stream, HTML, XML, text, a `RawJsonResponse` or a redirect.
- The action catches a failure after its side effect and answers with a 5xx: the retry repeats the side effect.
- A header that the client needs is set by `res.setHeader` in the action. Set it in the `Headers` of the response options.
- The client needs a cookie from the reply: `Set-Cookie` is never repeated.
- The reply can be larger than `maxReplyBytes` (1 MiB), and the option is not raised.
**Not a break:** `Location` and `ETag`, which are stored.
**Source:** `docs/http/26-idempotency.md`, "What happens", "Headers of a replay".

    return new Redirect(`/orders/${order.id}`);        // bad: not stored, a retry places a second order
    return new Created({ id: order.id });              // good

### HTTP-IDEMPOTENCY-04 (block): each value that separates callers is part of the key

**Why:** One user who works in two shops sends the same key in both. Without the shop in the scope he gets the reply of the first
shop.
**Find:** Ask which values decide on what the action works: workspace, shop, organisation. Check if each one is in the URL, in the
body, or returned by an `IdempotencyScopePart`. Read `partOf` of new parts.
**Break:**
- The action takes such a value from a header, a cookie or `req.storage`, and no `IdempotencyScopePart` returns it.
- `partOf` returns a header as the client sent it, instead of a value that the server checked.
- The text has no word for its kind in front, or starts with `tenant:`, which belongs to `@spinajs/tenancy-http`.
- `partOf` returns an empty string or `workspace:undefined` when there is no value. It must return `undefined`.
**Not a break:** the tenant of `@spinajs/tenancy-http` and the principal, which are in the scope already.
**Source:** `docs/http/26-idempotency.md`, "Scope", "`IdempotencyScopePart`: custom implementation".

### HTTP-IDEMPOTENCY-05 (block): the application loads the store before it starts

**Why:** Without the import the model and its table are missing, and the start fails. With the memory store behind a load
balancer, a retry on another instance runs the action again.
**Find:** When an application gets its first `@Idempotent`, open its entry file, `package.json` and the `idempotency`
configuration.
**Break:**
- `@spinajs/idempotency` is not a dependency, or `import '@spinajs/idempotency'` comes after the bootstrap or is missing.
- `idempotency.store: 'MemoryIdempotencyStore'` in the production configuration of an application with several processes.
- Old rows are never removed: no `@spinajs/idempotency-scheduler` and no own job that sweeps.
**Source:** `docs/http/26-idempotency.md`; `docs/idempotency/README.md`, "Stores", "Sweeping".

### HTTP-IDEMPOTENCY-06 (block): nothing around the route breaks the claim or misses a replay

**Why:** The claim must be visible to other requests at once, and replays skip the policies and most middlewares.
**Find:** For a route with `@Idempotent`, read the other decorators from the bottom up, the global middlewares, and every
policy and server middleware that opens a transaction. For a changed middleware, check the routes with `@Idempotent` it covers.
**Break:**
- A policy or a server middleware opens one transaction around the whole request. A second request then waits for the first one
  instead of getting 409.
- An audit or a header that every reply must have sits in an `'outer'` or `'inner'` middleware. An early replay does not enter
  them. Use `'beforePolicy'` or a server middleware.
- A limit that must also count retries stands above `@Idempotent()`. It must be below it.
- Side effects outside the transaction of the action, such as a mail, are described as "exactly once". The route runs at least
  once.
- The `Idempotency-Key` header is logged or stored. `req.storage.IdempotencyKey` holds the hash.
**Source:** `docs/http/26-idempotency.md`, "Middlewares on an early replay", "Guarantees", "The key on the request store";
`docs/http/18-throttling.md`, "Per-route limits: `@RateLimit`".

    @Post()
    @RateLimit(10, 60, 'principal')     // replays are not counted
    @Idempotent({ required: true })
    // For a limit that counts retries too, write @RateLimit below @Idempotent.

## Deadlines

### HTTP-DEADLINE-01 (block): a time limit for a request is `@Deadline` or `http.deadline`

**Why:** A timer in the action answers the client, but the query goes on. A second answer then comes when it ends.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `http.deadline.ms` | One upper limit for every request | One route that needs longer: `@Deadline` only shortens |
| `@Deadline(ms)` | A route that must be faster; works without `http.deadline` | Extending the limit |
| Timeout of the resilience pipeline of `@spinajs/util` | One call to a partner, with its own fallback | The whole request |
| A job in the queue and `202` | Work that takes minutes | Work that the caller waits for |

**Find:** Look in controllers and middlewares for `setTimeout`, `Promise.race`, `withTimeout` and a 504 or 408 that the code
builds. For each `@Deadline`, compare its value with `http.deadline.ms` and with the timeout of the proxy.
**Break:**
- A timer or `Promise.race` in an action that answers when time is up.
- `@Deadline(60000)` with `http.deadline.ms: 30000`, meant to give the route more time.
- `http.deadline.ms` equal to or above the timeout of the proxy in front.
- A short global deadline that also covers exports or uploads that take longer.
**Source:** `docs/http/29-request-deadlines.md`, "How it works", "Configuration", "Decorators".

### HTTP-DEADLINE-02 (block): the abort signal reaches the slow calls, and no work that must go on

**Why:** The framework cannot stop an action. Without the signal the report goes on after the 504, and retries of the client pile
up more of them.
**Find:** For a route with `@Deadline`, or in an application with `http.deadline.enabled`, take the slow calls of the action:
`fetch`, long queries, waits. Check that `req.storage.signal` reaches them. Then look at work that is started without `await`.
**Break:**
- The route got a `@Deadline`, and its `fetch` or other slow call that can take a signal gets none.
- The code reads `signal` as if it were always there. It is set only while a deadline applies.
- The signal is given to work that must outlive the request: a job, an audit write, a compensation.
- The `TimeoutError` of the signal is caught and turned into an empty result.
- An `onAround` on such a route does not handle `RouteClientGone`, which it gets when the deadline has answered.
**Not a break:** a step after which the state must stay consistent, such as a write that has started, without a signal.
**Source:** `docs/http/29-request-deadlines.md`, "Important behaviour", "Pass the signal to I/O";
`docs/http/recipes/08-stay-responsive-under-load.md`, "Pitfalls".

    const res = await fetch(url);                          // bad: goes on after the 504
    const res = await fetch(url, { signal });              // good: signal is req.storage.signal

## Maintenance and load

### HTTP-LOAD-01 (block): refusing for maintenance or load uses the shipped middlewares

**Why:** An own flag misses static files, the access log and the answer that closes the connection during a stop.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `http.maintenance`, `MaintenanceMode.enable()` | Nobody but allowed paths may use the application | Reads must go on |
| Own server middleware at an order of 2.55 | Only writes are refused, as in the docs example | A full stop |
| `http.concurrency` | The process must not take more requests than it can serve | One greedy client, a slow route |
| `@RateLimit`, `http.throttle` | One client sends too much | Total load |
| `HttpServer.State`, `ConcurrencyLimit.InFlight` in a readiness route | The load balancer should send traffic elsewhere | Refusing requests |

**Find:** Look for a flag such as `maintenance`, `readOnly` or `busy` that actions, policies or middlewares read, for own counters
of running requests, and for a 503 that the code builds.
**Break:**
- An own flag or policy that answers 503 in place of `MaintenanceMode`.
- An own counter of requests in flight. It exists as `InFlight`.
- An own flag for "the server is stopping", to refuse requests. `MaintenanceMode` answers that by itself.
**Source:** `docs/http/recipes/08-stay-responsive-under-load.md`, "How it works", "Variations";
`docs/http/15-server-middlewares.md`, "`ServerMiddleware`: custom implementation".

### HTTP-LOAD-02 (block): maintenance can be switched off again, by the right people, on every process

**Why:** When the switch route is not in the allowed list, its own 503 stops the call that ends the maintenance. Without a policy
anybody can take the service down.
**Find:** For each use of `MaintenanceMode` or `http.maintenance`, read `allow`, the guard of the switch route and the number of
processes that the application runs.
**Break:**
- The path of the switch route or of the health check is missing in `http.maintenance.allow`, or is written without
  `http.controllers.route.prefix`.
- The switch route has no `@Access` or `@Policy`.
- `enable()` is called on one process of several, and nothing tells the others.
- The code changes `http.maintenance` in the configuration at runtime. It is read once. Use `enable()` and `disable()`.
- `http.static.order` below 2.5, when static files must be refused too.
**Source:** `docs/http/27-maintenance-mode.md`, "Configuration", "Important behaviour", "Switch maintenance from an admin
route".

### HTTP-LOAD-03 (fix): the concurrency limit counts on long replies and several processes

**Why:** Each event stream and each download holds a slot until it ends. Some open dashboards can use up the whole limit, and all
others get 503.
**Find:** When `http.concurrency` is set or changed, look for `SseResponse` and large file responses in the application. When such
a route is added, look for `http.concurrency.enabled`.
**Break:**
- `max` is sized for short requests, and the application serves event streams from the same process.
- The value is described as a limit for the whole cluster. It is per process.
- The value is used to protect a database from running queries, and the actions do not take the signal. A client that leaves frees
  the slot while its query runs.
**Source:** `docs/http/28-concurrency-limit.md`, "Important behaviour".

## Changes inside the package

### HTTP-THROTTLE-20 (block): both limiters count the same address and fail closed

**Why:** The path rules, `@RateLimit` and the sign-in limits share one store. A difference between them opens a way around one.
**Find:** In changes of `Throttle.ts` and `RateLimit.ts`, follow the key, the address, the answer and the error path.
**Break:**
- The address is not `storage.realIp`, with the socket address as the only fallback, or an IPv6 address is not reduced by
  `http.throttle.ipv6Prefix`.
- A failing store lets the request through.
- Another part than `tenant:` enters the key, or `shared: true` no longer removes it.
- Options are converted instead of refused: `"5"` as a limit, `1` as `headers`.
- The format of the key changes, and the changeset does not say that running windows start again.
**Lint covers:** `no-unchecked-client-address` for `req.ip` and `X-Forwarded-*`.
**Source:** `docs/http/18-throttling.md`, "How it works", "Scope parts and `by: 'tenant'`", "Important behaviour".

### HTTP-IDEMPOTENCY-20 (block): an early replay stays limited to the same full principal and the same request

**Why:** It skips the policies. One condition less gives the reply of one caller to another one.
**Find:** In changes of `packages/http/src/idempotency/**`, go through the list in "Replays before the policies" and find the line
for each condition. Read `test/idempotency-replay-before-policy.test.ts`.
**Break:**
- A replay before the policies for an anonymous or restricted principal, a share link, another fingerprint, or a record that is
  not complete.
- An error of the store on the early check ends the request. It must go on to the policies and the claim.
- The claim happens before the policies, so a 401 or 403 could be stored.
- The claim is released after `RouteClientGone` with `beforeRoute: false`, or after a crash. The action may still commit.
- `Set-Cookie` is stored or repeated.
- The raw header is written to the store, to `req.storage` or to a log.
**Source:** `docs/http/26-idempotency.md`, "Replays before the policies", "What happens", "Headers of a replay".

### HTTP-DEADLINE-20 (block): after a deadline the chain stops, and nothing answers twice

**Why:** The action still runs when the 504 is sent. A late reply on the same response throws or cuts another answer.
**Find:** In changes of `RequestDeadline.ts`, and of code in the chain that awaits something, look at what happens when the timer
fires during the `await`.
**Break:**
- Code after an `await` goes on to a policy, a middleware or the action, with no check of `repliedInPlace(res)`.
- The 504 does not go through the reply pipeline.
- The timer is not cleared in `onFinish`, or the signal does not abort when the client leaves.
- `@Deadline` moves the deadline later.
- A late error of the action is logged as an error of the request.
**Source:** `docs/http/29-request-deadlines.md`, "How it works"; `packages/http/CLAUDE.md`, "Invariants".

### HTTP-LOAD-20 (block): each counted request gives back one slot, and maintenance does not resolve the server

**Why:** A slot that is not given back is lost until the restart. The limit then shrinks until every request gets 503.
**Find:** In changes of `ConcurrencyLimit.ts`, follow a request that is counted, refused, and aborted by the client. In changes of
`MaintenanceMode.ts`, look at injected services and listeners.
**Break:**
- A refused request lowers the count in `onFinish`, or a counted one does not.
- A subclass hook of the docs (`super.onBefore(ctx)`) no longer counts the same requests.
- `MaintenanceMode` injects `HttpServer`, which resolves it. It follows the events of the container.
- Listeners are not removed in `dispose()`.
- During the stop, allowed paths get a normal answer, or the `Connection: close` is missing.
**Source:** `docs/http/28-concurrency-limit.md`, "How it works"; `docs/http/27-maintenance-mode.md`, "How it works".

## Features without a rule

- `http.throttle.ipv6Prefix`: a number with a checked range, and the default fits.
- `retryAfter` and `message` of maintenance and of the concurrency limit: texts and numbers of the operator.
- `idempotencyDocumentation`, `answerDocOf`, `resolveIdempotentOptions`, `parseIdempotencyKey`: helpers for an own generator or
  gate, which ordinary code does not use.
- Mounting `IdempotencyMiddleware` with `@Middleware()`: the registration fails by itself.
- Wrong `ttl`, wrong window or unknown option: each one stops the start.
- A `RateLimitMiddleware` subclass that overrides `onRegister` without `super`: it refuses every request, so it shows at once.
- Login throttle of `@spinajs/authn` and the limits of the authn routes: the area of that package checks them.
