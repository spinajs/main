# Rate-limit expensive routes

Cap how often one client may call a route: per address for anonymous callers, per signed-in principal for users. Over the limit the client gets 429 with `Retry-After`, before your action runs.

## When to use

- An anonymous form (contact, sign-up, password reset) attracts bots.
- A route is expensive (a report, a search, a call to a paid API) and one user must not starve the others.
- A library route ships a limit that each app should be able to tune or turn off.

## What you need

- Packages: `@spinajs/http`
- `http.trustProxy` set when the app runs behind a proxy, or every client shares the proxy's counter ([Client IP](../17-client-ip-and-trust-proxy.md)).
- For `'principal'` limits, a principal on the request: `@spinajs/authz-http` or `@spinajs/authn-http` sets it.

## Steps

1. Put `@RateLimit(limit, windowSeconds, by?)` on a route, or on a controller for each of its routes. Stack two to combine a burst limit with a sustained one; each counts on its own.

```ts sample
import { BaseController, BasePath, Body, Ok, Post, Public, RateLimit } from '@spinajs/http';

@BasePath('contact')
export class ContactController extends BaseController {
  /** 3 messages a minute and 20 a day per client address */
  @Post('/')
  @Public('anyone may write to support')
  @RateLimit(3, 60)
  @RateLimit(20, 86400)
  public send(@Body() message: object) {
    return new Ok({ received: true, message });
  }
}

@BasePath('reports')
@RateLimit(60, 60, 'principal') // every route: 60 a minute per signed-in user
export class ReportsController extends BaseController {
  @Post('sales')
  @RateLimit(5, 3600, 'principal') // and this one: 5 an hour
  public sales() {
    return new Ok({ queued: true });
  }
}
```

2. Ship a limit the app can change. The options form reads the numbers from a configuration key, falls back to `default`, and can send the `X-RateLimit-*` headers.

```ts sample
import { BaseController, BasePath, Get, Ok, Query, RateLimit } from '@spinajs/http';

@BasePath('search')
export class SearchController extends BaseController {
  @Get('/')
  @RateLimit({
    config: 'app.rateLimit.search',
    default: { limit: 120, windowSeconds: 60, headers: true },
  })
  public search(@Query() q?: string) {
    return new Ok({ q, hits: [] });
  }
}
```

   The app then tunes it, or takes it off:

```ts
export default {
  app: {
    rateLimit: {
      search: { limit: 600 }, // windowSeconds and headers from the default
      // search: false,       // no limit on the route
    },
  },
};
```

3. Add a coarse rule in front of a whole path prefix, refused before authentication and routing run. It is off until `http.throttle.enabled` is set; the first matching rule wins.

```ts
export default {
  http: {
    throttle: {
      enabled: true,
      rules: [
        { path: '/api/v1/auth/password', methods: ['POST'], limit: 5, windowSeconds: 300 },
        { path: '/api/v1/auth', methods: ['POST'], limit: 60, windowSeconds: 60 },
      ],
    },
  },
};
```

4. Try it:

```sh
for i in 1 2 3 4; do curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' localhost:3000/contact; done
# 200 200 200 429
curl -i 'localhost:3000/search?q=lamp'
# X-RateLimit-Limit: 120, X-RateLimit-Remaining: 119, X-RateLimit-Reset: <unix seconds>
```

   The 429 body: `{ "error": { "code": "E_TOO_MANY_REQUESTS", "message": "Too many requests, try again later" } }` with `Retry-After` in seconds.

## How it works

- `@RateLimit` mounts `RateLimitMiddleware`, an `'outer'` route middleware: it runs after the [policy gate](../13-policies.md) and before the other middlewares, the argument checks and the action. A request a policy refused is not counted.
- Each route counts on its own key: the route, the numbers and the client (`ip:<address>` or `principal:<type>:<id>`; an anonymous request counts by address). An IPv6 client counts per `/64` network (`http.throttle.ipv6Prefix`), so it cannot get a fresh window per address.
- Windows are fixed: one opens at the first hit and resets `windowSeconds` later. Counters live in the `ThrottleStore`, by default `MemoryThrottleStore` in the process.
- `http.throttle` rules are the `ThrottleMiddleware` server middleware, which runs before CSRF, authentication and routing, and also sees 404 probes.

Details: [Throttling](../18-throttling.md).

## Variations

- **Your own throttled answer.** `answer: (retryAfterSeconds) => new RawJsonResponse(401, { error: { code: 'E_SIGN_IN_FAILED' } }, { Headers: [{ Name: 'Retry-After', Value: String(retryAfterSeconds) }] })` keeps the answer of a sign-in route uniform, so a throttled client cannot tell it from a wrong password.
- **Your own counting key.** `key: (ctx) => ...` counts per pending sign-in or per session the server already validated. Never take the key straight from a header or a body field: a client picks a new value per request ([the options form](../18-throttling.md#the-options-form-configured-limits-answer-headers-key)).
- **A floor for every route.** `http.routes.middlewares: [{ service: 'RateLimitMiddleware', options: [600, 60] }]`; a route with its own `@RateLimit` replaces the floor, and `@RateLimit({ config: false })` exempts one.
- **Several instances.** Register a shared `ThrottleStore` (Redis or any store with an atomic increment) with `@Injectable(ThrottleStore)` ([custom store](../18-throttling.md#throttlestore-custom-implementation)).
- **Together with `@Idempotent`.** Put `@RateLimit` below `@Idempotent()` to count retries, above it to let replays through uncounted. A signed-in user's completed key on a route with policies is replayed before any limit, in either order ([Replays before the policies](../26-idempotency.md#replays-before-the-policies)).

## Pitfalls

- Behind a proxy without `http.trustProxy`, every client has the proxy's address and shares one counter.
- `MemoryThrottleStore` counts per process: with N instances the effective limit is N times the limit.
- `{ limit: 0 }` closes the route; it does not mean "unlimited". Use `false` in the configured value, or `@RateLimit({ config: false })`.
- In `http.throttle.rules`, list specific paths before broad ones, and include `http.controllers.route.prefix` in each path.
- The `X-RateLimit-*` headers are off unless a rule or a route sets `headers: true`. Keep them off where the answer must not reveal a limiter.
- The routes shipped by `@spinajs/authn-http` already carry their own limits, configured under `authn.http.rateLimit.*` ([authn-http rate limits](../../authn-http/25-rate-limits.md)).

## See also

- [Throttling](../18-throttling.md)
- [Client IP and trusted proxies](../17-client-ip-and-trust-proxy.md)
- [Route middlewares](../14-route-middlewares.md)
- [Make a create route safe to retry](07-make-create-safe-to-retry.md)
