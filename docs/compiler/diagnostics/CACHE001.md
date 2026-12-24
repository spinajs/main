# CACHE001

**Cache declaration that has nothing to cache.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route with `CacheControl` or `@ResponseCache` where the declaration never works:

- the route's method is one the middleware does not mount on. `CacheControl` mounts on GET, HEAD and FILE routes, `@ResponseCache` on GET and HEAD;
- the route returns nothing (`void`, `undefined`, `null`, `never` or `NoContent`);
- the route returns one of Node's streams;
- a FILE route with `@ResponseCache`, which keeps no files.

Only a declaration on the route itself is checked. One on the controller covers routes of every method, so it is not reported.

## Why it matters

The code says that the reply is cached and it is not. With `@ResponseCache` a method other than GET and HEAD also fails the start of the application.

## Example

```ts sample
// src/controllers/prices.ts
import { BaseController, BasePath, CacheControl, Middleware, Ok, Post, Public } from '@spinajs/http';

@BasePath('prices')
@Public('demo API')
export class PricesController extends BaseController {
  @Post('search')
  @Middleware(CacheControl, 60)
  public search() {
    return new Ok([{ sku: 'A1', price: 10 }]);
  }
}
```

## Fix

Remove the declaration, or make the route one that can be cached:

```ts sample
// src/controllers/prices.ts
import { BaseController, BasePath, CacheControl, Get, Middleware, Ok, Public } from '@spinajs/http';

@BasePath('prices')
@Public('demo API')
export class PricesController extends BaseController {
  @Get('search')
  @Middleware(CacheControl, 60)
  public search() {
    return new Ok([{ sku: 'A1', price: 10 }]);
  }
}
```

## Output

```text
warning CACHE001 src/controllers/prices.ts:6:3  PricesController.search declares CacheControl on a POST route, where it never runs: CacheControl mounts on GET, HEAD and FILE routes only.
```

## Related

- [Limits of the cache rules](../12-cache-rules.md#cache001-and-cache004): return types that are not recognised.
- [`CacheControl`](../../http/33-built-in-route-middlewares.md#cachecontrol-and-nostore) and [`@ResponseCache`](../../cache-http/README.md).
- [All diagnostic codes](README.md).
