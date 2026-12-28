# Throttling

`ThrottleMiddleware` caps how many requests one client address may send to a path in a fixed time window, before any route code runs. Rules match by path prefix and HTTP method; a request over the limit gets 429 with `Retry-After`. Counters live in a `ThrottleStore`: in process memory by default, or in a shared store you provide for several instances.

It is off by default. For a limit on one route, declared next to the route, use [`@RateLimit`](#per-route-limits-ratelimit): it counts in the same `ThrottleStore` and answers the same 429.

`ThrottleMiddleware` does **not** replace the login throttle of `@spinajs/authn`, which limits per account and per IP on the login flow itself.

## How it works

When it resolves (Order 3, after `RealIp`):

1. Reads `http.throttle`, which the configuration schema checked at boot (a bad rule or `ipv6Prefix` fails the boot with `InvalidConfiguration`). Not enabled: `isEnabled()` is false and nothing is mounted.
2. No rules: logs a warning and mounts nothing.

Per request (`onBefore`):

1. Finds the **first** rule whose `path` is a prefix of `req.path` on a segment boundary (case-insensitive) and whose `methods` include the request method (or that has no `methods`). No rule: the request goes on.
2. Builds the key `<ip>:<rule.path>:<methods or *>`. The address is `req.storage.realIp`, else the socket address. An IPv6 address is replaced by its network, `<network>/<prefix>` with `http.throttle.ipv6Prefix`, so a client that owns a whole /64 cannot get a fresh window per address. IPv4 and IPv4-mapped addresses are keyed whole.
3. Calls `ThrottleStore.increment(key, windowSeconds)`.
4. Only for a rule with `headers: true`: sets `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (Unix seconds).
5. Over the limit: returns the 429 `Response` with `Retry-After` (seconds, at least 1) and `{ error: { code: 'E_TOO_MANY_REQUESTS', message: 'Too many requests, try again later' } }`. It goes through the reply pipeline, so the `onAfter` of the server middlewares entered before it (timing headers, for one) see it.
6. A store that throws: the request fails closed; the global error answer answers it.

`MemoryThrottleStore` keeps fixed windows in a `Map`. A window starts at the first hit and resets after `windowSeconds`. Expired keys are dropped on their next hit and in a full sweep every 10,000 increments (`MemoryThrottleStore.SWEEP_INTERVAL`).

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.throttle.enabled` | `boolean` | `false` | | Turns the middleware on. |
| `http.throttle.ipv6Prefix` | `integer` | `64` | 16 to 128 | IPv6 clients are counted per prefix of this many bits. `@RateLimit` counts the same; authn's ip keys take it unless `authn.throttle.ipv6Prefix` is set. |
| `http.throttle.rules` | `IThrottleRule[]` | `[]` | | Checked in order; the first match wins. |
| `http.throttle.rules[].path` | `string` | required | non-empty path prefix | Matched against the request path, including `http.controllers.route.prefix`. |
| `http.throttle.rules[].methods` | `string[]` | all methods | HTTP methods | Methods the rule applies to. |
| `http.throttle.rules[].limit` | `integer` | required | ≥ 0; 0 refuses every request | Requests allowed per window per address. |
| `http.throttle.rules[].windowSeconds` | `integer` | required | ≥ 1 | Window length. |
| `http.throttle.rules[].headers` | `boolean` | `false` | | `true`: `X-RateLimit-*` headers on every request the rule counts, the 429 included. Off, the 429 carries only `Retry-After`. |

```ts
export default {
  http: {
    throttle: {
      enabled: true,
      rules: [
        // Most specific first: the first matching rule wins.
        { path: '/api/v1/auth/password', methods: ['POST'], limit: 5, windowSeconds: 300 },
        { path: '/api/v1/auth', methods: ['POST'], limit: 10, windowSeconds: 60 },
        { path: '/api/v1/search', limit: 120, windowSeconds: 60 },
      ],
    },
  },
};
```

### Opting in to the rate-limit headers

Neither an `http.throttle` rule nor `@RateLimit` sends `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` unless asked: reporting the remaining budget is a choice. A rule opts in with `headers: true`, a route with `@RateLimit({ ..., headers: true })` or with `headers: true` in its configured value. Without them, the 429 still carries `Retry-After`. Turn them on for an API whose clients pace themselves on the budget; leave them off where the answers must not reveal a limiter.

```ts
export default {
  http: {
    throttle: {
      enabled: true,
      rules: [{ path: '/api/v1/search', limit: 120, windowSeconds: 60, headers: true }],
    },
  },
};
```

### Rules match the resolved path

A rule is compared with `req.path`, the path the client requested. A controller whose `@BasePath({ config, default })` is moved by configuration (the credential admin routes under `authn.http.admin.basePath`, the authz admin routes under `authz.http.admin.basePath`) answers on its configured path, so a rule written for the default path stops covering it. Write the rule for the path the app serves, and include `http.controllers.route.prefix`.

### Rate limits for the authn routes

The anonymous routes of `@spinajs/authn-http` (login, the code, key and passkey logins and challenges, the reset and
code requests, the reset, verification and registration) and the OIDC begin and callback routes of
`@spinajs/authn-oidc` ship a `@RateLimit` each, **on by default**, with numbers from configuration
(`authn.http.rateLimit.*`, `authn.oidc.rateLimit.*`). The per-route numbers live there, not in path rules:
[authn-http rate limits](../authn-http/25-rate-limits.md), [authn-oidc rate limits](../authn-oidc/13-rate-limits.md).
They answer as the route's own throttle does (the uniform 401 login failure on credential routes) and send no
`X-RateLimit-*` headers.

What `http.throttle` adds is the coarse layer: one rule over the whole `/auth` prefix, refused before the session
restore and the token checks run.

```ts
export default {
  http: {
    throttle: {
      enabled: true,
      ipv6Prefix: 64,
      rules: [
        // Above what the shipped per-route limits let one client send in a minute: only floods reach it.
        // Recompute it when more /auth routes get limits of their own.
        { path: '/auth', methods: ['POST'], limit: 300, windowSeconds: 60 },
      ],
    },
  },
};
```

The two layers run at different points, and that is the trade-off:

| | `http.throttle` path rule (server, Order 3) | Shipped `@RateLimit` (route, `'outer'`) |
| --- | --- | --- |
| Runs before | CSRF, the session restore, bearer and signature checks, the principal preload, routing, the policy gate | the bot check, the IP throttle gate, the body validation and the action only |
| Cost of a refused request | the lowest: no session or token work | the session restore and the token checks are already spent |
| Sees | every path under the prefix, 404 probes included | the matched route only |
| Follows a moved route (`http.controllers.route.prefix`) | no: rewrite the rule | yes |
| Answer | the 429 `E_TOO_MANY_REQUESTS` with `Retry-After` | the route's own throttled answer, the uniform 401 on credential routes |
| Configured by | app config only | shipped defaults, overridden per route in config |

- Keep one coarse rule; tune the per-route numbers in `authn.http.rateLimit.*` and `authn.oidc.rateLimit.*`. A
  request counts in both layers, which only throttles more.
- Leave `headers` unset on the coarse rule: the authn answers are uniform on purpose, and `X-RateLimit-*` headers on
  them would reveal the limiter. Its 429 keeps `Retry-After`; it is not the route's own throttled answer.
- An app that copied the former per-path list (register, password, code, verify, the challenges, token revocation)
  can drop those rules: the shipped limits cover each route with the same numbers.
- Back-channel logout (`POST /auth/oidc/:provider/backchannel-logout`) sits under `/auth` and is a server-to-server
  call from the IdP: a coarse rule counts it per IdP address. Exclude it (a more specific rule for it, listed first,
  with a high limit) if your IdP sends logouts in bulk.

The counters are per process unless you register a shared `ThrottleStore`. Behind a proxy set `http.trustProxy` (with `@spinajs/authn-http`, `authn.http.trustProxy` counts too), or every client shares the proxy's address.

## Per-route limits: `@RateLimit`

`@RateLimit(limit, windowSeconds, by = 'ip')`, or `@RateLimit(options)` (see [the options form](#the-options-form-configured-limits-answer-headers-key)), mounts `RateLimitMiddleware` on a route, or on every route of a controller. It counts requests in a fixed window in the registered `ThrottleStore` and over the limit answers the same 429 body with `Retry-After` as `ThrottleMiddleware`. The `X-RateLimit-*` headers are [opt-in](#opting-in-to-the-rate-limit-headers), with the options form's `headers: true`. No `http.throttle.enabled` is needed.

| Argument | Type | Default | Meaning |
| --- | --- | --- | --- |
| `limit` | `integer` | required | Requests allowed per window. `0` closes the route: every request gets the 429, without `Retry-After` or `X-RateLimit-Reset`, and nothing is counted. With `headers: true` it carries `X-RateLimit-Limit: 0` and `X-RateLimit-Remaining: 0`. |
| `windowSeconds` | `number` | required | Window length, > 0. |
| `by` | `RateLimitKey`: `'ip' \| 'principal' \| 'tenant'` | `'ip'` | `'ip'`: per client address, an IPv6 address per `http.throttle.ipv6Prefix` network, as `ThrottleMiddleware` counts. `'principal'`: per authenticated principal (`req.storage.Principal` from `@spinajs/authz-http`, else `req.storage.AuthnPrincipal`); an anonymous request is counted per address. `'tenant'`: per tenant, see [Scope parts and `by: 'tenant'`](#scope-parts-and-by-tenant). |

```ts sample
import { BaseController, BasePath, Ok, Post, RateLimit } from '@spinajs/http';

@BasePath('reports')
export class ReportController extends BaseController {
  // A burst and a sustained limit count apart.
  @Post()
  @RateLimit(5, 60, 'principal')
  @RateLimit(50, 3600, 'principal')
  public generate() {
    return new Ok({ queued: true });
  }

  @Post()
  @RateLimit(10, 600)
  public contact() {
    return new Ok();
  }
}
```

- Each route counts apart: the key is the route's method and mounted path, the limit, the window, the request's [tenant](#scope-parts-and-by-tenant) (with `@spinajs/tenancy-http`) and the client (`ip:<address>` or `principal:<type>:<id>`). A `ThrottleMiddleware` rule covering the same path counts on its own key; a request then pays both.
- It is an `'outer'` route middleware: it runs after the policy gate and before the route's other middlewares, the argument extraction and the action. A request a policy refuses is not counted.
- Other `'outer'` middlewares, such as `@Idempotent()`, share its stage, and there the bottom decorator runs first. With `@Idempotent()` below `@RateLimit`, a retry the idempotency key answers (a 409 while the first request runs, a replayed reply) is answered before the limit counts it and carries no `X-RateLimit-*` headers. Put `@RateLimit` below `@Idempotent()` to count retries too, except those of a signed-in user on a route with policies: a completed key of theirs is [replayed before the policies](26-idempotency.md#replays-before-the-policies), and so before any limit.
- Wrong arguments (a non-integer or negative `limit`, a window that is not a positive number, an unknown `by`) fail the route registration with `RouteRegistrationException`; an `http.throttle.ipv6Prefix` outside 16..128 fails the boot with `InvalidConfiguration`. With the options form, wrong options in code (an unknown option, an `answer` or `key` that is not a function, a `headers` that is not a boolean, a missing `default` next to `config`) fail it with `InvalidArgument`, a wrong configured value with `InvalidOption` naming the key; both are wrapped in `RouteRegistrationException`. Options and configured values are checked by `DataValidator` (`@spinajs/validation`) against the `http.rateLimit.*` schemas, never coerced: `@spinajs/http` adds `http.rateLimit.` to `validation.strict.idPrefixes` ([strict schema ids](../validation/02-validator-options.md#strict-schema-ids)), so `"5"` or `headers: 1` is refused instead of becoming `5` or `true`. An app config with the boolean form `validation.strict: true` replaces that object: the validator then keeps only the shipped `authn.` and `authz.` prefixes and coerces the `@RateLimit` options again. Use `validation.strict: { idPrefixes: [], ajvStrict: true }` instead.
- A store that throws fails the request closed, as for `ThrottleMiddleware`.
- With two limits on a route that both send headers, the `X-RateLimit-*` headers are those of the top-most `@RateLimit`: decorators apply bottom-up, so the one nearest the method runs first and the top-most one last.
- `RateLimitMiddleware` is registered as `RouteMiddleware`: `http.routes.middlewares: [{ service: 'RateLimitMiddleware', options: [600, 60] }]` gives every route its own counter of 600 requests a minute per address. A route that declares its own `@RateLimit` (on the route or its controller) drops this global entry: a middleware type is mounted once per route, and the route's declaration wins, so the floor and the route's limit do not stack. A route that must never be limited, not even by the floor, declares `@RateLimit({ config: false })`. With `MemoryThrottleStore` a floor keeps one key per route and client network (swept every 10,000 increments); with a shared store it adds one store round trip to every route.

### Scope parts and `by: 'tenant'`

Of the parts registered as `IdempotencyScopePart` (the parts `@Idempotent` and `@ResponseCache` key by), a rate-limit key carries the request's tenant and nothing else: the part written `tenant:<id>`, which `@spinajs/tenancy-http` registers. The key is `<route>:<tenant>:<subject>`, the tenant percent-encoded as `encodeURIComponent` writes it (`tenant%3Aacme`), so two tenants never share a counter. Without a tenant part the key is what it was before. The `tenant:` prefix is reserved for tenancy's part: an application part that writes it is taken for the tenant.

```ts
@RateLimit({ limit: 1000, windowSeconds: 3600, by: 'tenant' })   // one counter per tenant, whoever sends the request
@Post('export')
public export() { ... }
```

`by: 'tenant'` counts that part: the key is `<route>:tenant%3A<id>`. The tenant is the one the tenant middleware admitted (it runs before the policy gate, so before the limit), never a header as the client sent it. A request with no tenant:

- on a route that requires a tenant never reaches the limit: `TenantMiddleware` refuses it first (404);
- on a `@NoTenant()` route is counted per client address, as `by: 'principal'` counts an anonymous request;
- on an `@AllTenants(reason)` route is counted under `tenant:*`, one counter for every caller of that route.

A request naming an unknown tenant is refused before any `@RateLimit` counts it, so an `http.throttle` rule (which runs before routing) is what limits a client probing tenant ids.

An application's own `IdempotencyScopePart` (an API key, a client id read from a header) never enters a rate-limit key: a client could choose its value and get one budget per value. A limit per one of the application's own values is a `key`.

A limit read from configuration (`@RateLimit({ config })`) is read once, when the route mounts. When its root key is branched (`Configuration.isBranched`: a [configuration branch](../configuration/11-configuration-branches.md) or a branch provider sets something under that root), for example because `tenancy.config.overridable` lists it or another path under the same root, it is read on every request instead, and a tenant's own limit applies inside its scope. An app value of `false` then takes the limit off for every tenant without one of its own. Whoever may write that tenant's settings can then raise the limit or turn it off (`false`): list a limit as overridable only when that is intended.

The tenant part multiplies what one client may send: a limit of 5 per address becomes 5 per address in each tenant the client can name (an anonymous client names any active tenant by host or path). A limit that guards something shared by all tenants, such as sign-in attempts against accounts that are not per tenant, declares `shared: true`, or sits on a route without a tenant scope (`@NoTenant()`), where no tenant part is added:

```ts
@RateLimit({ limit: 5, windowSeconds: 60, shared: true })   // 5 tries a minute per address, in all tenants together
@Post('login')
public login() { ... }
```

`shared: true` leaves the tenant part out of the key; `by` still decides what is counted (`by: 'tenant'` with `shared: true` still counts per tenant). It is an option of the decorator, not a key of a configured limit, so no configuration can turn it off. Do not list a shared limit in `tenancy.config.overridable`: a tenant's own limit or window gives that tenant a counter of its own (the numbers are part of the key), and `false` turns the limit off in that tenant. A `key` does not do the same: its value is stored under the route's key and the tenant part like any other subject.

### The options form: configured limits, `answer`, `headers`, `key`

`@RateLimit(options)` takes an `IRateLimitOptions` object. A library route uses it to ship a limit the app can change or turn off, and to keep the throttled answer the route already documents.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `config` | `string` or `false` | none | `false` alone (`@RateLimit({ config: false })`, no other option): the route is declared unlimited in code. Nothing is mounted, the global floor is dropped, and a `@RateLimit` of the controller is off on that route. A string: the configuration key, read once, when the route is mounted, unless its root key is [branched](#scope-parts-and-by-tenant). Its value is `{ limit?, windowSeconds?, by?, headers? }`, merged over `default`, or `false`: the route has no `RateLimitMiddleware` limit, not even a global `http.routes.middlewares` floor (under a branched root, a tenant may still set a limit of its own). An unset key uses `default`. `{ limit: 0 }` is not "unlimited": it closes the route. |
| `default` | `IRateLimitSettings` | required with `config` | `{ limit, windowSeconds, by?, headers? }` used when the key is not set (or when there is no `config`). |
| `limit`, `windowSeconds`, `by` | as in the positional form | | Inline settings, without `config`. Combined with `config` they are refused. |
| `answer` | `(retryAfterSeconds: number) => Response` | the 429 above | The throttled answer. It sets its own headers, such as `Retry-After`. A closed route (`limit: 0`) passes `windowSeconds`. |
| `headers` | `boolean` | `false` | `true`: `X-RateLimit-*` headers on every counted response, and a `Retry-After` set by the middleware next to an `answer`. Off: no `X-RateLimit-*`; without an `answer`, the 429 over the limit carries `Retry-After` itself, a closed route's 429 has none; an `answer` decides. A `headers` in the configured value (or in `default`) wins over this option. `false` also keeps `headers` out of the keys the configured value and `default` may set, so the app cannot turn the headers on. |
| `key` | `(ctx: IMiddlewareContext) => string \| undefined` | none | A counting key of its own per request, such as a session handle; `undefined` or `''` counts by `by`. It is stored as `key:<value>` under the route's key, so it never shares a counter with an address or a principal. |
| `shared` | `boolean` | `false` | `true`: the request's tenant (with `@spinajs/tenancy-http`) stays out of this route's key, so one client is counted once across all tenants. Code only; see [Scope parts and `by: 'tenant'`](#scope-parts-and-by-tenant). |

A `key` limits per value, so it is only as strong as the value is hard to vary. A key read straight from the request (a header, a cookie, a body field) is chosen by the client: a new value per request gets a new counter, and the `by` fallback never applies. Derive it from state the server validated (a session it found, a pending sign-in it looked up), and keep an address limit on the same route, a second `@RateLimit` or an `http.throttle` rule, for the requests that never reach that state. The value is written to the store in clear: hash secrets, with an HMAC keyed by a server secret for low-entropy values such as login names or emails, which a bare SHA-256 does not hide.

```ts sample
import { createHmac } from 'node:crypto';
import { BaseController, BasePath, Ok, Post, RateLimit, RawJsonResponse } from '@spinajs/http';

// The route's own throttled answer: the same 401 as any other failed sign-in.
const throttledSignIn = (retryAfterSeconds: number) =>
  new RawJsonResponse(401, { error: { code: 'E_SIGN_IN_FAILED' } }, { Headers: [{ Name: 'Retry-After', Value: String(retryAfterSeconds) }] });

const KEY_SECRET = process.env.RATE_LIMIT_KEY_SECRET ?? '';

@BasePath('sign-in')
export class SignInController extends BaseController {
  @Post()
  @RateLimit({
    config: 'app.rateLimit.signIn',
    default: { limit: 30, windowSeconds: 60 },
    answer: throttledSignIn,
    // X-RateLimit-* would tell a throttled client from a wrong password: the app may not turn them on
    headers: false,
  })
  public password() {
    return new Ok();
  }

  // Per pending sign-in: a server middleware looked it up from the session cookie and put its id in res.locals.
  @Post()
  @RateLimit({
    limit: 5,
    windowSeconds: 300,
    key: ({ res }) => {
      const pending = res.locals.pendingSignInId as string | undefined;
      return pending ? createHmac('sha256', KEY_SECRET).update(pending).digest('hex') : undefined;
    },
  })
  // Per address, for the requests without a pending sign-in.
  @RateLimit(30, 300)
  public code() {
    return new Ok();
  }
}
```

The app then overrides the shipped numbers, or turns the limit off:

```ts
export default {
  app: {
    rateLimit: {
      signIn: { limit: 10 }, // windowSeconds and by from the default
      // signIn: false,      // no limit on the route
      // signIn: { limit: 0 }, // NOT unlimited: refuses every request
    },
  },
};
```

- The numbers are read once, when the route is mounted, and a change needs a restart, unless the root key is [branched](#scope-parts-and-by-tenant): then they are read on every request.
- The store key is the same as in the positional form, `rate:<METHOD> <path>:<limit>/<window>:<subject>`: changed numbers start fresh windows.
- `RateLimitMiddleware`'s `limit`, `windowSeconds` and `by` hold the effective settings once the route is mounted.
- In `http.routes.middlewares` the options form is `options: [{ limit: 600, windowSeconds: 60 }]`, with `headers: true` to send the `X-RateLimit-*` headers; `answer` and `key` need code, so they only come from a decorator or a subclass.
- A package that ships configured limits describes each key with `rateLimitSchema(default, route, opts?: RateLimitSchemaOptions)` in its configuration schema: `false` or `{ limit?, windowSeconds?, by?, headers? }`, with the default filled and unknown or out-of-range settings refused at boot. For a route declared with `headers: false`, pass `{ headers: false }` as `opts`: the schema then refuses `headers` too, as the middleware does when the route mounts.
- `RateLimitDefault` types a table of shipped defaults: `limit`, `windowSeconds` and `by` required, `headers` optional.

```ts sample
import { BaseController, BasePath, Ok, Post, RateLimit } from '@spinajs/http';

@BasePath('webhooks')
@RateLimit(60, 60)
export class WebhookController extends BaseController {
  // Called by a partner in bursts from a few addresses: never limited, not even by a global floor.
  @Post()
  @RateLimit({ config: false })
  public delivery() {
    return new Ok();
  }
}
```

### In API documents

A mounted `RateLimitMiddleware` tells API document generators what it adds to its route (`documentation(route)`, see [route middlewares](./14-route-middlewares.md)):

- The default answer: a `429` with the `E_TOO_MANY_REQUESTS` body and `Retry-After`, the shared `TooManyRequests` response. A closed route's 429 (`limit: 0`) has no `Retry-After`.
- With the headers on, as the decorator and the configured value resolve them: `X-RateLimit-*` and `Retry-After` on the throttled answer, the default one or a marked `answer` (a closed route sends only `X-RateLimit-Limit` and `X-RateLimit-Remaining`), `X-RateLimit-*` on the route's own success answers (a closed route has none), and an `x-rate-limit` extension with the effective `{ limit, windowSeconds, by }`, without `by` when a `key` counts instead. With them off, the numbers stay out of the document. The configuration key never appears.
- The document shows the app's value only. A limit whose app value is `false` but whose root is [branched](#scope-parts-and-by-tenant) is mounted and documents nothing: no 429, although a tenant with a limit of its own gets one.
- An `answer` of the route documents nothing unless it is marked with `documentedAnswer(fn, { status, description, type?, retryAfter? })` (`IAnswerDoc`): the document then shows that status with its description, the named body `type` (resolved like `@response 429 {AuthnError}`) and, with `retryAfter: true`, `Retry-After`. `documentedAnswer` marks `fn` itself and returns it; `answerDocOf(fn)` reads the mark.
- Each `RateLimitMiddleware` on a route documents on its own; a generator decides which one wins for a status. A route's own `@RateLimit` is mounted after the controller's, and replaces a global floor of the same class. `@spinajs/http-swagger` lets the later one win, so the route's own answer is documented, keeps a status the JSDoc documents, and lists the `x-rate-limit` entries of each limit that sends `X-RateLimit-*` ([Policies and access](../http-swagger/05-policies-and-access.md#route-middlewares)).

```ts sample
import { BaseController, BasePath, Ok, Post, RateLimit, RawJsonResponse, documentedAnswer } from '@spinajs/http';

const throttledSignIn = documentedAnswer(
  (retryAfterSeconds: number) => new RawJsonResponse(401, { error: { code: 'E_SIGN_IN_FAILED' } }, { Headers: [{ Name: 'Retry-After', Value: String(retryAfterSeconds) }] }),
  { status: 401, description: 'Sign-in failed', type: 'SignInError', retryAfter: true },
);

@BasePath('sign-in')
export class DocumentedSignInController extends BaseController {
  @Post()
  @RateLimit({ limit: 30, windowSeconds: 60, answer: throttledSignIn })
  public password() {
    return new Ok();
  }
}
```

### Configured limits of a package

A package with several configured routes keeps their shipped limits in one table and builds both the schema and the decorators from it:

| Export | Meaning |
| --- | --- |
| `RateLimitDefaults<N>` | A read-only table of `RateLimitDefault` per route name `N`. |
| `rateLimitsSchema(defaults, routes, description?, opts?)` | The JSON schema of the package's `rateLimit` object: one `rateLimitSchema(defaults[name], routes[name], opts)` entry per name, `{}` by default, an unknown name refused. `routes` names what each entry limits, for its description. |
| `configuredRateLimit(root, defaults, opts?)` | A factory `(name, { answer?, key?, shared? }) => @RateLimit` reading `<root>.<name>` over `defaults[name]`. A route takes no `headers` of its own: `opts.headers: false` keeps them off every route of the factory, `true` sends them unless the config says otherwise. |

```ts sample
import { configuredRateLimit, rateLimitsSchema } from '@spinajs/http';
import type { RateLimitDefaults } from '@spinajs/http';

export const REPORTS_RATE_LIMITS = Object.freeze({
  generate: { limit: 10, windowSeconds: 600, by: 'principal' },
} as const satisfies RateLimitDefaults);

const { default: _root, ...settings } = rateLimitsSchema(REPORTS_RATE_LIMITS, { generate: 'POST /reports' });

export const REPORTS_RATE_LIMIT_SCHEMA = {
  $id: 'app/reports.rate-limit.configuration.schema.json',
  $configurationModule: 'reports.rateLimit',
  ...settings,
};

// @ReportsRateLimit('generate') on the route
export const ReportsRateLimit = configuredRateLimit('reports.rateLimit', REPORTS_RATE_LIMITS);
```

- Pass the same `opts` to both helpers. With `{ headers: false }` the schema refuses a configured `headers` at boot, and every route of the factory refuses it when it mounts. `{ headers: true }` is no lock: the config may still turn them off. Without `opts.headers`, the config decides the headers of each route.
- Register the schema as the shipped packages do: `registerConfigurationSchemaAtImport` at import and `registerConfigurationSchema` in a `Bootstrapper` (both from `@spinajs/configuration`).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ThrottleStore` (abstract) | Class `ThrottleStore`, autoinjected into `ThrottleMiddleware` and `RateLimitMiddleware`; singleton | `MemoryThrottleStore` (`@Injectable(ThrottleStore)`) | none shipped | Register your store with `@Injectable(ThrottleStore)` (or `DI.register(Mine).as(ThrottleStore)`) before `HttpServer` resolves; the last registration wins. |
| `ThrottleMiddleware` | `ServerMiddleware` list, Order 3 | `ThrottleMiddleware` | | Subclass and `DI.register(Mine).as(ThrottleMiddleware)` before `HttpServer` resolves; override `onBefore(ctx)`, calling `super.onBefore(ctx)` for the configured rules. |
| `RateLimitMiddleware` | `RouteMiddleware`, `@NewInstance()` (one per route), mounted by `@RateLimit` | `RateLimitMiddleware` | | Subclass and mount it with `@Middleware(Mine, limit, windowSeconds, by)` or `@Middleware(Mine, options)` (an `onRegister` override must call `super.onRegister`, or the route fails its requests closed), or `DI.register(Mine).as(RateLimitMiddleware)` before `Controllers` resolves. |

Members:

| Member | Meaning |
| --- | --- |
| `increment(key, windowSeconds): IThrottleHit \| Promise<IThrottleHit>` | Count one hit and return `{ count, resetAt }`; `count` includes this hit, `resetAt` is epoch milliseconds. |

### `ThrottleStore`: custom implementation

Behind a load balancer, memory counters are per instance: the effective limit is `limit × instances`. Share them through Redis (or any store with an atomic increment and expiry). The sketch uses a minimal client interface so it works with `ioredis` or `node-redis`:

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { IThrottleHit, ThrottleStore } from '@spinajs/http';

/** The two commands the store needs; ioredis and node-redis both provide them. */
export interface IRedisLike {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<number>;
  pttl(key: string): Promise<number>;
}

@Injectable(ThrottleStore)
export class RedisThrottleStore extends ThrottleStore {
  protected Redis: IRedisLike;

  constructor() {
    super();
    this.Redis = DI.resolve('throttle-redis') as unknown as IRedisLike;
  }

  public async increment(key: string, windowSeconds: number): Promise<IThrottleHit> {
    const redisKey = `throttle:${key}`;
    const count = await this.Redis.incr(redisKey);
    let ttl = await this.Redis.pttl(redisKey);

    if (ttl < 0) {
      // The first hit opens the window; so does the next one when a process died before it set the expiry.
      ttl = windowSeconds * 1000;
      await this.Redis.pexpire(redisKey, ttl);
    }

    return { count, resetAt: Date.now() + ttl };
  }
}

// Register the client under the name the store reads, before HttpServer resolves:
// DI.register(() => new Redis(process.env.REDIS_URL)).as('throttle-redis');
```

## Important behaviour

- `ThrottleMiddleware` is off by default; enabling it with no rules logs a warning and does nothing. `@RateLimit` needs no configuration.
- The first matching rule wins: a broad rule listed first shadows the specific ones after it.
- Path matching is case-insensitive and on segment boundaries: `/auth` covers `/auth/login` but not `/authority`.
- The path includes `http.controllers.route.prefix`; write it in the rule.
- Counting is per client address, the one `RealIp` resolves for authn too. Set [`http.trustProxy`](17-client-ip-and-trust-proxy.md) behind a proxy, or every client shares the proxy's counter.
- `MemoryThrottleStore` limits per process; with N instances the effective limit is N × `limit`.
- A failing store answers the request with the store's error (500), it does not let the request through.
- `limit: 0` is not "unlimited": `@RateLimit` closes the route, an `http.throttle` rule refuses every request it covers.
- `X-RateLimit-*` headers are opt-in, for `http.throttle` rules and `@RateLimit` alike: set `headers: true`.

## Best practices

- Throttle the unauthenticated surface (login, password reset, sign-up) with low limits and long windows.
- Prefer `@RateLimit` for a limit that belongs to one route: it follows the route when `@BasePath` or `http.controllers.route.prefix` moves it, where a path rule would stop matching.
- Count by `'principal'` on authenticated, expensive routes, so clients behind one NAT do not share a limit.
- Put specific rules before broad ones.
- Use a shared store whenever more than one instance serves traffic.

## Patterns and antipatterns

```ts
// Don't: the broad rule matches first; the password rule never applies.
rules: [
  { path: '/auth', limit: 10, windowSeconds: 60 },
  { path: '/auth/password', limit: 5, windowSeconds: 300 },
]

// Do
rules: [
  { path: '/auth/password', limit: 5, windowSeconds: 300 },
  { path: '/auth', limit: 10, windowSeconds: 60 },
]
```

## Examples

### Check the fixed window in a unit test

```ts sample
import { MemoryThrottleStore } from '@spinajs/http';

const store = new MemoryThrottleStore();
const key = '203.0.113.7:/auth:POST';

const first = store.increment(key, 60);
const second = store.increment(key, 60);

console.log(first.count, second.count); // 1 2
console.log(second.resetAt === first.resetAt); // true: one window, opened by the first hit
```

## Related

- [Client IP and trusted proxies](17-client-ip-and-trust-proxy.md): the address the counters use.
- [Server middlewares](15-server-middlewares.md): `Order` and replacement.
- [`@spinajs/authn`](../authn/README.md): per-account login throttling.
- [Validator options](../validation/02-validator-options.md#strict-schema-ids): the strict, non-coercing validation of the `@RateLimit` options.
