# Key cached replies by your own request context

A stored reply is found again by its key. When the reply depends on something the key does not hold, another
request gets the wrong reply: a header the action reads, a region a middleware detected, the version of the
application. Name request headers in `vary`, and put any value from the request store into the key with a
`ResponseCacheKeyPart`.

## When to use

- The action reads a request header: an API version, a client platform, a feature flag.
- A server middleware puts a value into `req.storage` that changes the reply: a region, a sales channel, a plan.
- Replies cached before a deployment must not be served after it.

## What you need

- Packages: `@spinajs/cache-http`, `@spinajs/http`, `@spinajs/di`
- A route with `@ResponseCache` ([Cache a route's reply per user](01-cache-a-route-per-user.md) or
  [Share one cached reply](02-share-one-reply-between-callers.md)).

## Steps

1. A server middleware puts the value into the request store. Declare the field on `IActionLocalStoregeContext` so it
   is typed.
2. A class registered with `@Injectable(ResponseCacheKeyPart)` returns the part of the key for each request, or
   `undefined` to add nothing. Prefix the part with its kind (`region:eu`), so parts of two kinds never meet.
3. A header the action reads goes into `vary`.

```ts sample
import { ResponseCache, ResponseCacheKeyPart } from '@spinajs/cache-http';
import { Injectable } from '@spinajs/di';
import { BaseController, BasePath, Get, Header, Ok, Public, Req, ServerMiddleware } from '@spinajs/http';
import type { IActionLocalStoregeContext, IMiddlewareContext, Request } from '@spinajs/http';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    region?: string;
  }
}

const REGIONS = new Set(['eu', 'us']);

@Injectable(ServerMiddleware)
export class RegionMiddleware extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 6;
  }

  public onBefore({ req, storage }: IMiddlewareContext): void {
    const country = req.headers['cf-ipcountry'];
    storage.region = typeof country === 'string' && country.toUpperCase() === 'US' ? 'us' : 'eu';
  }
}

@Injectable(ResponseCacheKeyPart)
export class RegionKeyPart extends ResponseCacheKeyPart {
  public partOf(storage: IActionLocalStoregeContext): string | undefined {
    return storage.region !== undefined && REGIONS.has(storage.region) ? `region:${storage.region}` : undefined;
  }
}

@Injectable(ResponseCacheKeyPart)
export class BuildKeyPart extends ResponseCacheKeyPart {
  public partOf(): string | undefined {
    return process.env.BUILD_ID ? `build:${process.env.BUILD_ID}` : undefined;
  }
}

const RATES: Record<string, number> = { eu: 4.9, us: 7.5 };

@BasePath('shipping')
export class ShippingController extends BaseController {
  @Get('quote')
  @ResponseCache({ ttl: '10m' })
  public quote(@Req() req: Request) {
    const region = req.storage.region ?? 'eu';
    return new Ok({ region, rate: RATES[region] }, { Headers: [{ Name: 'Cache-Control', Value: 'private, max-age=60' }] });
  }

  @Get('options')
  @Public('shipping options are public')
  @ResponseCache({ ttl: '15m', scope: 'shared', sharedBecause: 'shipping options depend only on the client API version', vary: ['x-api-version'] })
  public options(@Header('x-api-version') apiVersion?: string) {
    return new Ok({ apiVersion: apiVersion ?? '1', carriers: ['dhl', 'ups'] });
  }
}
```

`quote` is cached per principal, and the same user may call it from two regions: without `RegionKeyPart` the first
region's rate would reach the second. `@Req()` is allowed there; a `'shared'` or `'tenant'` route refuses it, and
takes what it reads as `@Query`, `@Param` or `@Header` arguments, as `options` does.

## How it works

- `ResponseCacheKeys` takes every class registered under `ResponseCacheKeyPart`, also one of a parent container,
  calls `partOf()` with the request's store for each request, sorts the parts and hashes them into the key, so the order
  of registration does not matter.
- `vary` names are read lower-cased from the request; a header sent twice counts as its list. On a `'shared'` or
  `'tenant'` route a `@Header` argument whose header is not in `vary` fails the start of the application.
- The package registers `LanguageKeyPart` itself: the language `@spinajs/intl-http` detected (`req.storage.language`)
  is already part of every key.
- A key part that throws is read as a failed cache call: the request runs uncached and the route logs a warning.

Details: [The key](../README.md#the-key), [What the key leaves out](../README.md#what-the-key-leaves-out).

## Variations

- **Drop everything on deploy.** `BuildKeyPart` above gives every build keys of its own, so a new version never serves
  a reply an older one stored, also when both share one store during a rolling deployment. The old entries end with
  their `ttl`.
- **A per-tenant value without tenancy.** An `IdempotencyScopePart` of `@spinajs/http` or a `CacheScope` of
  `@spinajs/cache` also reaches the key, and either one lets a `scope: 'tenant'` route start
  ([Cache per tenant](../../cache/recipes/04-cache-per-tenant.md)).

## Pitfalls

- **An unkeyed input leaks.** A value the reply depends on that is neither in `vary` nor in a key part makes two
  callers share one entry. On a per-principal route that leaks between sessions of one user; on a shared route,
  between users.
- **High-cardinality parts.** A part from a free-form value (a full `User-Agent`, a timestamp) gives every request its
  own entry, so nothing is ever hit. Map the value to a few known ones first, as `RegionKeyPart` does with `REGIONS`.
- **Attributes of the principal are not in the key.** The time of the sign-in, the session handle and the principal's
  attributes (an OIDC department claim) are left out. A reply that depends on an attribute needs a key part that
  returns it; a reply that depends on the sign-in time must not be cached.
- **The `Host` header is not in the key.** A reply that builds absolute URLs needs `vary: ['host']`, plus
  `x-forwarded-host` and `x-forwarded-proto` behind a proxy.

## See also

- [The key](../README.md#the-key)
- [Server middlewares](../../http/15-server-middlewares.md)
- [Cache per tenant](../../cache/recipes/04-cache-per-tenant.md)
- [Share one cached reply between callers](02-share-one-reply-between-callers.md)
