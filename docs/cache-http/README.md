# `@spinajs/cache-http`

A server-side cache of whole JSON replies. A GET route marked `@ResponseCache` runs once per key; until the stored
reply expires or one of its tags is invalidated, the same request gets the stored reply and the action does not run.

The policies run on every request, a stored reply included, so a revoked route permission is refused at once. What a
stored reply holds does not change until it ends (see "Invalidation and failures").

Nothing is cached unless a route carries the decorator. The replies live in a named cache of
[`@spinajs/cache`](../cache/README.md).

## Install

```sh
npm install @spinajs/cache-http
```

The replies go to the cache `default`, which exists without configuration. A per-principal route, the default, also needs
[`@spinajs/authz-http`](../authz-http/README.md): it resolves the principal the key reads.

## Quick start

```ts sample
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, Get, Ok, Query } from '@spinajs/http';

declare function invoicePage(page: number): Promise<object[]>;

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('list')
  @ResponseCache({ ttl: '5m', tags: ['any:invoice'] })
  public async list(@Query() page: number) {
    return new Ok(await invoicePage(page), { Headers: [{ Name: 'Cache-Control', Value: 'private, max-age=60' }] });
  }
}
```

The `Cache-Control` of the reply matters: with `@spinajs/authn-http` a signed-in caller's reply is `no-store`, and not
stored, unless the route sets its own ([What is stored](#what-is-stored)).

## Options

| Option | Default | Meaning |
|---|---|---|
| `ttl` | required | How long a stored reply is served: milliseconds or a duration (`'5m'`); capped by `cache.maxTtl`, then shortened at random by up to `cache.ttlJitter` (10 %) |
| `swr` | none | How long after `ttl` the stored reply is still served while one request runs the route again; no effect with `store: 'validator'` |
| `scope` | `'principal'` | Who shares a stored reply: the principal that asked, every principal of the tenant (`'tenant'`), everyone (`'shared'`) |
| `sharedBecause` | none | Required with `'tenant'` and `'shared'`, refused with `'principal'`: why the reply is the same for every caller who gets it, as `@AllTenants(reason)` asks for its reason |
| `vary` | `[]` | Request headers whose values are part of the key |
| `tags` | `[]` | Tags the reply depends on: `cache().invalidate(tags)` drops it, and so does a write through the ORM that bumps one of them ([Tags from the ORM](01-tags-and-validators.md#tags-from-the-orm)) |
| `cache` | `'default'` | The cache (`cache.caches.<name>`) that keeps the replies |
| `store` | `'body'` | `'validator'` keeps only the `ETag` of the reply, not the reply ([Tags and validators](01-tags-and-validators.md)) |

```ts
@ResponseCache({ ttl: '1m', swr: '10m', scope: 'shared', sharedBecause: 'the price list is public' })
```

A `@ResponseCache` on a route that has one already replaces it, with all its options: a subclass that overrides an
inherited route writes its own, and the route of the parent keeps the first. The decorator mounts the route middleware
`ResponseCacheMiddleware`, or `ResponseValidatorMiddleware` with `store: 'validator'`.

### What is refused

A wrong or unknown option throws `InvalidArgument` at import, with the name of the route (`Prices.list: @ResponseCache …`).
So does a `'tenant'` or `'shared'` scope without `sharedBecause`, and the decorator on a controller class.

The application does not start (`RouteRegistrationException`, with the route and the reason) when:

- the route is not GET or HEAD;
- a `CacheControl` is written above `@ResponseCache` on the route;
- `cache` names a cache that `cache.caches` does not have;
- a `'tenant'` or `'shared'` route takes an argument the key does not hold
  ([Arguments of a shared route](#arguments-of-a-shared-route));
- a `'tenant'` or `'shared'` route, or its controller, mounts a middleware that declares `PerPrincipalReply`
  ([What is stored](#what-is-stored));
- a `'tenant'` route has nothing that puts the tenant into the key.

Two mistakes show only at the first request, because the mounted middlewares are known only then. The route then
always runs uncached, and one error on the logger `cache` names the middleware: an inner middleware mounted after
`@ResponseCache`, on any scope, or a middleware of `http.routes.middlewares` that declares `PerPrincipalReply`, on a
`'tenant'` or `'shared'` route.

`spinajs doctor` warns about some mistakes earlier: `CACHE001`, `CACHE002` and `CACHE010` of the
[cache rules](../compiler/12-cache-rules.md). `spinajs build` reports `CACHE010` too.

## The key

A stored reply is found again by a SHA-256 hash of: the route, the scope, the principal (scope
`'principal'`), the URL with its query as sent, the `Accept` and `x-data-transform` headers, each `vary` header with its
name (a header sent twice counts as its list; header names in any case), the tenant of the request (from
`@spinajs/tenancy-http`), the language `@spinajs/intl-http` detected (`req.storage.language`), and the parts of every
registered `ResponseCacheKeyPart`. `@spinajs/cache` adds the segments of its `CacheScope` providers. The request
method is not in it: a HEAD request is answered from a stored GET reply, and a HEAD request on a GET route stores
nothing.

The tenant reaches the key through `@spinajs/tenancy-http`, through the `CacheScope` of `@spinajs/tenancy-cache`, or
through any other `IdempotencyScopePart` or `CacheScope`. A `'tenant'` route fails its registration when there is
none; the check cannot tell a tenant part from another one (a region part passes it too), and a request without a
tenant gets no tenant part: such requests share their replies. A request across all tenants (`@AllTenants(reason)`) has
entries of its own; with `@spinajs/tenancy-cache` nothing is stored for it.

**A reply that depends on anything else must say so**, or another request gets it: a request header the action reads
belongs in `vary`; a value a middleware puts into `req.storage` needs a key part:

```ts
@Injectable(ResponseCacheKeyPart)
export class RegionKeyPart extends ResponseCacheKeyPart {
  public partOf(storage: IActionLocalStoregeContext) {
    return 'region' in storage && typeof storage.region === 'string' ? `region:${storage.region}` : undefined;
  }
}
```

Register a `ResponseCacheKeyPart`, an `IdempotencyScopePart` or a `CacheScope` as a class, in the root container. One
registered as a factory, or a `@NewInstance()` class, is not asked, so its part is not in the key.

The principal is `req.storage.Principal`, which `@spinajs/authz-http` resolves. On a per-principal route a request
runs uncached, and the route logs one warning for each of these reasons:

- it has no such principal. That is also the case with `@spinajs/authn-http` alone: its `req.storage.AuthnPrincipal`
  is not read. With `@spinajs/authz-http` installed the principal is read, but see "What is stored": authn-http's
  `no-store` keeps a signed-in caller's reply out of the store unless the route sets its own `Cache-Control`;
- its principal is unauthenticated (the anonymous principal every caller without credentials gets): a page for
  visitors is cached with `scope: 'shared'`;
- its principal is not one the key can read whole: an `id` that is not a string (a number from an application's own
  principal source, for example), an `authenticated` that is not `true` or `false`, a malformed ceiling, delegation or
  sign-in.

The principal's part of the key holds its type and id, its ceiling, delegation, impersonator and companions, the
strength of its sign-in (method, strategy, assurance and MFA steps) and the tenant the sign-in is bound to. So a
principal with a ceiling, a delegation, an impersonation, a share link or companions has entries of its own, apart from
the same user's unrestricted ones, and a reply computed for a step-up (`aal2`) sign-in never reaches an `aal1` session
of the same user.

### What the key leaves out

Not in the key: the time of the sign-in, the session handle, the principal's attributes, its source, the external
login (provider and session id) and the identity object. So a stored reply can differ only between sessions of **one**
identity, never between two identities. When that difference matters, the route must not be cached per principal:

```ts
// principal.authn.authenticatedAt >= env.now - 300s shows the payout details: a reply stored in minute 1 of a fresh
// sign-in reaches the same session at minute 10, and another session of the user that signed in an hour ago, until ttl
// principal.authn.sessionHandle != null (session callers only): a token caller of the same user usually differs in
// method or strategy, which are keyed, but nothing guarantees that
// resource.department == principal.attributes.department, the department asserted by an OIDC or SAML claim: after the
// identity provider changes it, the user's next session gets the old department's rows until ttl
```

Leave such a route uncached, or, for an attribute, put the value into the key with a `ResponseCacheKeyPart`; the time
of a sign-in cannot be keyed. A `FreshAuth` policy is not affected: the policies run on every request, a stored reply
included.

What the action reads of the request without an argument (the ambient request store, `req` through a wrapper) is not
in the key either, nor is the `Host` header. On a `'tenant'` or `'shared'` route a reply that builds URLs from the
request host (`req.hostname`, `req.protocol`) needs `vary: ['host']`, and `x-forwarded-host` (and `x-forwarded-proto`)
behind a proxy: otherwise one caller's `Host` header plants its links in the reply every caller gets. An action that
reads `Accept-Language` itself needs `vary: ['accept-language']`, with or without `@spinajs/intl-http`, which never
reads that header. The key holds no build or version of the application: a reply cached before a deployment is served
after it until it ends, and two versions behind one shared store exchange their replies; invalidate the route's tags on
deploy, or register a `ResponseCacheKeyPart` that returns the build id. Two applications that share one Redis need a
`cache.redis.keyPrefix` each ([`@spinajs/cache-redis`](../cache-redis/README.md#install-and-configure)): with the same
prefix, cache name and route path they compute the same keys.

The `vary` option of `CacheControl` only tells browsers and proxies what a reply depends on. It puts nothing into the key
and does not stop a shared reply from being stored: name the header in the `vary` of `@ResponseCache` as well. Two cases
do stop it: `*`, and `Cookie` or `Authorization` on a route that sets a `Vary` of its own (see
[What is stored](#what-is-stored)).

## Arguments of a shared route

On a `'tenant'` or `'shared'` route only arguments from the URL (`@Query`, `@Param`), the container and `Accept` are in
the key. A `@Header`, `@Cookie` or `@UserAgent` argument needs its header in `vary`, `@Referer()` both `referer` and
`referrer`, and `@Header()` must name its header (`@Header('x-region')`): http names an argument only after the routes
are registered. Any other argument (the request body, session, IP, the current principal or user, `@Lang()`, the
orm-http model and filter arguments, an application's own resolver) fails the registration: cache such a route with
scope `'principal'`.
An action that takes `@Req()` or `@Res()` fails the registration too.

http also passes `req`, `res` and `next` after the declared arguments: an action with more parameters than declared
arguments fails the registration, but one that reads them through a default or rest parameter, `arguments`, or under
a method decorator that wraps the action (`@Measure()` of `@spinajs/log`, whose wrapper takes `...args`) cannot be
seen. A `'tenant'` or `'shared'` action must not read the request at all, whatever decorates it; it takes what it needs
as `@Query`, `@Param` or `@Header` arguments.

## A request with a body

The body is not in the key. A request that has one (a `Transfer-Encoding`, or a `Content-Length` other than 0) runs
uncached on every scope, whatever the route declares: no stored reply and no early 304 answers it, its reply and its
`ETag` are not kept, and the route logs a warning the first time. Requests of the same route without a body are cached
as before, so a filter that a client may send in the URL or in the body is cached only from the URL. Only these two
headers are read: a middleware of your own must not fill `req.body` on a request that has neither.

## What is stored

Only a reply that answers no error with status 200, a JSON content type and a body that parses as JSON (or none); whose
response sets no cookie (whoever set it, a session middleware included), has neither `no-store` nor `no-cache` in its
`Cache-Control` (a hit never asks the action again), says `private` only with scope `'principal'`, and does not say
`Vary: *`. On a `'tenant'` or `'shared'` route that sets a `Vary` of its own, a reply whose `Vary` names `Cookie` or
`Authorization` is not stored either: it was made for one caller. The fields that middlewares and hooks set are joined
into the route's own `Vary`, so they count there too: with `@spinajs/intl-http`, which adds `Vary: Cookie, X-Lang` to
every reply unless `intl.http.vary` is `false`, such a route is not stored on a wider scope. A `Vary` that only
middlewares set (intl-http, `CacheControl`, CORS with `Vary: Origin`) does not stop the storing; the language intl-http
detects (from `?lang`, the `lang` cookie or `X-Lang`) is in the key. Streams, files, text, XML and HTML replies are never
stored, nor the reply of a HEAD request on a GET route.
When the action ran and Express answers 304, because the client already holds the reply, the 200 behind that 304 is
stored; a 201 or 202 behind one is not.

The reply is stored after it was sent. It keeps its `Content-Type`, `Location`, `ETag` and, of the headers the route
set, only those that describe the body (`Content-Language`, `Content-Disposition`, `Last-Modified`, `Link`,
`Cache-Control`, `Expires`, `Vary`), on every scope: a route's `X-Request-Id`, CSRF token or rate-limit value belongs to
one request or session, and one principal has many. A header like that is set by a middleware, which sets it again on
a hit. Any other header the route sets itself is missing on a hit, also per principal. That includes `X-Total-Count` and
`Content-Range` of a [list reply](../http/10-responses.md#list-replies): do not cache a route whose clients read them, as
one that pages by the total breaks on its second request. The `Link` of a list reply is kept. A download keeps its filename
(`Content-Disposition`) and a route's `Cache-Control: public, max-age=120` stays. A value read back from the store is checked
before it is sent: a corrupt entry, or one an older version or another application wrote, is a miss and the route
runs.

`@spinajs/authn-http` sets `Cache-Control: no-store` on every request it finds a session or a principal for, before
the route runs. With it installed a signed-in caller's reply is therefore stored only when the route sets its own
`Cache-Control` (for example `private, max-age=60` in the reply's headers), which replaces that value. A per-principal
route without that header runs its action on every signed-in request, and logs one warning on the logger `cache` that
says so; a `'tenant'` or `'shared'` route is filled by callers without a session and served to everyone.

`CacheControl` answers `private` to every request that carries `Authorization`, whatever its own options say. A
`'tenant'` or `'shared'` route that also has a `CacheControl` therefore stores nothing for callers who sign in with a
bearer token. When only such callers use the route, set its `Cache-Control` in the action: leaving `CacheControl` off is
not enough with `@spinajs/authn-http`, whose `no-store` then stays.

A `'tenant'` or `'shared'` reply is the reply of the first principal that asked, after every hook: never share a route
whose reply depends on who asks. A route middleware that shapes the reply for the caller says so with
`public static readonly PerPrincipalReply = true` (the field filter of `@Access(…, { fields: 'filter' })`,
`AuthzFieldsMiddleware`, does), and a `'tenant'` or `'shared'` route that mounts one, on the route or on its
controller, fails its registration; mounted for every route (`http.routes.middlewares`), it keeps the route from being
answered from the store (next section). A request whose `x-data-transform` names a transformer marked the same way runs
uncached on every scope. A marked server middleware is not seen by this version: on a `'tenant'` or `'shared'` route
its view of the first caller is stored. `sharedBecause` is where the author vouches for the rest.

## A stored reply on its way out

It goes through the reply pipeline as `CachedResponse`, a `ReplayedResponse`: the `onAfter` hooks of the server
middlewares and of the route middlewares mounted before `@ResponseCache` run on it. Its `data` is the body as it was
sent, so those hooks have shaped it already. A hook of yours that must not change a body twice, such as one that wraps it
in an envelope, returns early when `ctx.response instanceof ReplayedResponse`
([Idempotent replays](../http/34-around-middlewares.md#idempotent-replays)); a filter has to run again and does not test
for it. The action does not run, nor do route middlewares mounted after `@ResponseCache`. That is why a `CacheControl`
on the same route goes below `@ResponseCache` (decorators are mounted bottom-up). A request whose
`If-None-Match` names the stored `ETag` gets 304 from the stored reply, after those hooks; with `store: 'validator'` only
the `ETag` is kept and the 304 goes out before the action ([Tags and validators](01-tags-and-validators.md)).

Route middlewares are mounted in this order: those of `http.routes.middlewares`, those of the controller, then those of
the route from the lowest decorator up. So only a decorator above `@ResponseCache` on the same route comes after it.

**Write every decorator that mounts a route middleware below `@ResponseCache`.** The policies run on every request, but
a middleware written above it would not run on a stored reply, so the cache does not answer such a route from the
store at all: on the first request it reads the middlewares mounted on the route, and when an inner one (no `Stage`, or
`'inner'`) with `onBefore`, `onAfter`, `onFinish` or `onAround` comes after it, the route runs uncached and one error on
the logger `cache` names the middleware. `'outer'` and `'beforePolicy'` middlewares run before the cache wherever they
are written and do not count. `@Access(…, { fields: 'filter' })` mounts such a middleware: write it below
`@ResponseCache` or on the controller, and the filter runs on every stored reply again. A field the caller lost is gone at
once; a field the caller gained appears when the stored reply ends.

```ts
@Get('invoices')
@ResponseCache({ ttl: '5m' })
@Access('invoice:read', { fields: 'filter' })   // below: cached, and filtered on every stored reply
public invoices() { ... }
```

## Stale while revalidate

With `swr`, an expired reply stays in the store for `swr` longer (`ttl` and `swr` together end at most `cache.maxTtl`
after the reply's tags were read). The first request of a process that finds it runs the route, gets the new reply and
stores it; while it runs, every other request of the key in that process gets the expired reply, each from its own
lookup. So the expired reply is served only while the cache still holds it valid for that request: never after one of
its tags was invalidated, never to a request of another key (another principal, tenant, language or `vary` value), and
never to a request of another cache scope. Other replicas keep serving the expired reply until their own first request
refreshes it.

The refresh is that first request: it runs the route with its own principal, tenant and request store and gets the new
reply; nothing runs in the background. Its reply is stored by the rules of "What is stored", under the tag versions its
own lookup read before the route ran, so an invalidation during the refresh leaves it invalid. A refresh that fails, or
whose reply is not stored, leaves the expired reply in place, and the next request of the process refreshes it again.
A stale reply goes out with the headers it was stored with: no `Age`, and the route's own `Cache-Control` (a
`max-age=60` stays `max-age=60`), so a browser or CDN may keep it `max-age` longer. Give a route with `swr` a short
`max-age`: `max-age=0` makes a client ask again each time, while `no-cache` would keep the reply out of the store.

## Concurrent requests

Concurrent requests of one key that find nothing in one process wait for the one that runs the route, then look the
key up again in their own scope and get the stored reply through their own reply pipeline, never the headers or
cookies of the request they waited for. When that run stores nothing (it failed, its client left, its reply is not
stored, an invalidation reached it), each waiter runs the route itself, after that whole run. A request waits at most
`cache.http.waitTimeout` (5 s), then runs the route itself; the route logs a warning at most once a minute. So a route
up to that slow runs once per key for a burst; a slower one once per `waitTimeout` wave. A lookup the store did not
answer within `cache.http.timeout` never waits. Disposing the container ends every wait at once, with its timer, and
each waiter goes on as one that gave up. A request of another key never waits; one of another cache scope (a tenant
only a `CacheScope` puts into the key) may wait for the same key in another scope, then runs its own. With
`store: 'validator'` no request waits: each one that gets no 304 from a kept `ETag` runs the action.

## Invalidation and failures

An entry is dropped when its `ttl` (and `swr`) ends or one of its `tags` is invalidated. Without `tags` it lives its
whole `ttl`. An error of the cache is logged on the logger `cache` and read as a miss: the route runs. Hits, misses and
skips are counted under the layer `http` ([Metrics and traces](../cache/02-metrics-and-traces.md)).

A stored reply is not checked again until it ends, `ttl` plus `swr`, at most `cache.maxTtl` (default `1h`):

- The rows an `.accessible()` or `@spinajs/authz-orm`-filtered query returned for the caller stay in a stored reply,
  so a caller whose access to a row was revoked keeps seeing it from the cache until then. Cache a row-filtered list
  with scope `'principal'` and a short `ttl` (and no `swr`), or do not cache it. With `import '@spinajs/cache-http/orm'`
  nothing is kept for a request whose action ran such a query
  ([Tags from the ORM](01-tags-and-validators.md#tags-from-the-orm)).
- A check the action makes itself is kept with its result: after
  `if (await authz.can(principal, 'salary:read'))` turned false for a caller, the caller still gets the stored reply,
  or a 304 for it, until it ends. Keep the `ttl` of such a route as short as the delay you accept, or do not cache it.
- A hit runs no query, so `@AuditReads` of `@spinajs/audit-orm` records only the miss. Do not cache a route that reads
  an audited model, or accept that its hits leave no read record. `@spinajs/audit-http`'s `Audit` and the policy
  decision log do run on a hit.

## Configuration

| Key | Default | What it does |
| --- | --- | --- |
| `cache.http.timeout` | `250` | Milliseconds the response cache waits for its cache to answer a lookup or a store. Past it the call is read as a miss and the request runs uncached; the route logs a warning, at most once per call and minute. A store call that answers later may still store the reply, under the tag versions read before the action ran, so an invalidation in between still wins. A key part or a cache call that throws is read the same way. |
| `cache.http.waitTimeout` | `5000` | Milliseconds a request that found nothing waits for another request of this process that runs the route for the same key. Past it the request runs the route itself and may store its reply; the route logs a warning (it names this key), at most once a minute. A whole number above 0, as `timeout`. |

## More

| Page | What |
|---|---|
| [Tags and validators](01-tags-and-validators.md) | The reply's `ETag` kept under its tags, 304 before the action, `store: 'validator'`, reads the action reports, tags from the ORM (`@spinajs/cache-http/orm`) |
| [Recipes](recipes/README.md) | Task-first guides: per-user and shared reply caches, 304 before the action, your own key parts |
