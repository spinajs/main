# CACHE004

**Public cache on a guarded route without `vary`.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A route that `CacheControl` caches as `public: true`, that has `@Access` or `@Policy` on it or on its class, and that names no `vary`.

The route's own `CacheControl` wins over its controller's for `public`. A `vary` on either of them counts, and `NoStore` on either turns the rule off.

## Why it matters

`public` lets a shared cache (a CDN, a proxy) keep the reply. Without `Vary` that cache may hand one user's reply to the next user, who may not even pass the route's check.

## Example

```ts sample
// src/controllers/reports.ts
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, CacheControl, Get, Middleware, Ok } from '@spinajs/http';

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get('totals')
  @Access('report:read')
  @Middleware(CacheControl, 300, { public: true })
  public totals() {
    return new Ok({ total: 10 });
  }
}
```

## Fix

Keep the reply in the caller's own browser:

```ts sample
// src/controllers/reports.ts
import { Access } from '@spinajs/authz-http';
import { BaseController, BasePath, CacheControl, Get, Middleware, Ok } from '@spinajs/http';

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get('totals')
  @Access('report:read')
  @Middleware(CacheControl, 300, { private: true })
  public totals() {
    return new Ok({ total: 10 });
  }
}
```

Two other answers keep `public: true`:

- `vary: ['Cookie']` names the request headers the reply depends on;
- `vary: []` states that the reply is the same for everyone who may ask for it. A shared cache then answers without the route's check, also to a caller the check would refuse.

## Output

```text
warning CACHE004 src/controllers/reports.ts:6:3  ReportsController.totals is cached as public by CacheControl and has @Access or @Policy, but names no vary: a shared cache may hand one user's reply to another. Name the request headers the reply depends on (vary: ['Cookie']), vary: [] when it is the same for everyone allowed, or declare private: true.
```

## Related

- [CACHE002](CACHE002.md): a shared copy of a reply that is redacted per caller.
- [`CacheControl`](../../http/33-built-in-route-middlewares.md#cachecontrol-and-nostore): what each option sends.
- [All diagnostic codes](README.md).
