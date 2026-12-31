# Share one cached reply between callers

A public price list or a product page is the same for every visitor. With `scope: 'shared'` one stored reply serves
everyone, and with `swr` an expired reply keeps being served while one request builds the next one. `scope: 'tenant'`
does the same inside one tenant.

## When to use

- A GET route returns the same JSON to every caller: a catalog, public settings, a list of countries.
- Visitors have no credentials, so a per-principal cache would store nothing for them.
- The data is the same for all users of one tenant, but differs between tenants.

## What you need

- Packages: `@spinajs/cache-http`, `@spinajs/cache`, `@spinajs/http`
- For `scope: 'tenant'`, a tenant in the key: [`@spinajs/tenancy-http`](../../tenancy-http/README.md), or an
  `IdempotencyScopePart` or `CacheScope` of your own.

## Steps

1. Set `scope: 'shared'` and say in `sharedBecause` why the reply is the same for every caller. A wider scope without
   a reason throws when the module is imported, with the route's name.
2. Take every input the action needs as `@Query`, `@Param` or `@Header` arguments. A `@Header` argument names its
   header, and that header goes into `vary`.
3. Add `swr` to keep serving an expired reply while one request runs the action again.
4. Invalidate the route's tag where the data changes.

```ts sample
import { Access } from '@spinajs/authz-http';
import { cache } from '@spinajs/cache';
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, CacheControl, Get, Header, Middleware, Ok, Param, Post, Public, Query } from '@spinajs/http';

interface Price {
  sku: string;
  amount: number;
  currency: string;
}

const prices: Price[] = [];

const PUBLIC_CATALOG = 'the catalog shows the same prices to every visitor';

@BasePath('catalog')
export class CatalogController extends BaseController {
  @Get('prices')
  @Public(PUBLIC_CATALOG)
  @ResponseCache({ ttl: '1m', swr: '10m', scope: 'shared', sharedBecause: PUBLIC_CATALOG, tags: ['catalog:prices'] })
  @Middleware(CacheControl, 30)
  public list(@Query() currency?: string) {
    return new Ok(prices.filter((p) => currency === undefined || p.currency === currency));
  }

  @Get('prices/:sku')
  @Public(PUBLIC_CATALOG)
  @ResponseCache({ ttl: '5m', scope: 'shared', sharedBecause: PUBLIC_CATALOG, vary: ['x-region'], tags: ['catalog:prices'] })
  public one(@Param() sku: string, @Header('x-region') region?: string) {
    return new Ok({ region: region ?? 'eu', price: prices.find((p) => p.sku === sku) ?? null });
  }

  @Post('prices')
  @Access('catalog:publish')
  public async publish(@Query() sku: string, @Query() amount: number) {
    prices.push({ sku, amount, currency: 'EUR' });
    await cache().invalidate(['catalog:prices']);
    return new Ok({ published: sku });
  }
}
```

5. A tenant-wide reply is the same with `scope: 'tenant'`. With `@spinajs/tenancy-http` installed the tenant of the
   request is part of the key, so two tenants never share an entry:

```ts
@Get('settings')
@ResponseCache({ ttl: '10m', scope: 'tenant', sharedBecause: 'every user of a tenant sees its public settings' })
public settings() { ... }
```

## How it works

- On a `'shared'` route the principal is not in the key. The first caller's reply is stored and served to everyone,
  after every `onAfter` hook ran for that caller. `sharedBecause` is where you vouch that nothing in it is personal.
- The application refuses to start when a shared route could leak: an argument the key does not hold (session, IP,
  current principal or user, `@Lang()`, any request body, `@Req()`, `@Res()`), a `@Header` whose header is not in
  `vary`, or a route middleware that declares `static PerPrincipalReply = true`, such as the field filter of
  `@Access(..., { fields: 'filter' })`.
- With `swr`, an expired reply stays in the store `swr` longer. The first request of a process that finds it runs the
  action and stores the new reply; while it runs, the other requests of that key in that process get the expired reply.
  Nothing runs in the background, and an invalidated tag ends the stale reply at once.
- A `'tenant'` route without anything that puts the tenant into the key fails the start of the application.

Details: [Arguments of a shared route](../README.md#arguments-of-a-shared-route),
[Stale while revalidate](../README.md#stale-while-revalidate).

## Variations

- **Several replicas.** Each process refreshes its own stale reply. Point the replies at a shared store
  ([`@spinajs/cache-redis`](../../cache-redis/README.md)) with `cache: '<name>'` so a reply stored by one replica serves
  the others.
- **The language.** With [`@spinajs/intl-http`](../../intl-http/README.md) the detected language is part of the key, so
  a shared route stores one reply per language with no `vary`.

## Pitfalls

- **Links built from the request host.** The `Host` header is not in the key. A reply that builds URLs from
  `req.hostname` or `req.protocol` needs `vary: ['host']`, and `x-forwarded-host` and `x-forwarded-proto` behind a
  proxy; otherwise one caller's `Host` plants its links in every caller's reply.
- **`CacheControl` and bearer tokens.** `CacheControl` answers `private` to every request with `Authorization`, and a
  shared route never stores a `private` reply. Callers with a bearer token are served stored replies but never fill
  them. On a route that only such callers use, set `Cache-Control` in the reply's headers instead: with
  `@spinajs/authn-http` a route without its own header stays `no-store`.
- **`vary` of `CacheControl`.** It tells browsers and proxies what the reply depends on, not this cache. Name the header
  in the `vary` of `@ResponseCache` too.
- **`swr` and browser caches.** A stale reply goes out with its stored `Cache-Control`, so a client may keep it
  `max-age` longer still. Keep `max-age` short on a route with `swr`.
- **Reading the request behind the key's back.** An action that reads the ambient request store, or `req` through a
  wrapper, is not seen by the registration check. A shared action reads nothing but its declared arguments.
- **A new deployment.** The key holds no build id: a reply cached before a deployment is served after it until it
  ends. Invalidate the route's tags on deploy, or add a build key part
  ([Key cached replies by your own request context](04-key-replies-by-request-context.md)).

## See also

- [Options of `@ResponseCache`](../README.md#options)
- [Serve stale values while one refresh runs](../../cache/recipes/03-stale-while-revalidate.md)
- [Cache per tenant](../../cache/recipes/04-cache-per-tenant.md)
- [Cache a route's reply per user and drop it after writes](01-cache-a-route-per-user.md)
