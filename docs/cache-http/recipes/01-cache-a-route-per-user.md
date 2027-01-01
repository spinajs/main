# Cache a route's reply per user and drop it after writes

A dashboard route that sums a user's invoices runs the same queries on every page load. Mark the route with
`@ResponseCache`: the first request of each user runs the action and stores its JSON reply, later requests of the same
user get the stored reply without running the action, and a write invalidates the reply's tags so nobody sees old data.

## When to use

- A GET route returns JSON that depends on who asks and is expensive to build.
- The same user asks for it again and again (a dashboard, a list the client polls, a page that reloads).
- Writes to the data are rare compared with reads, and each write path can name what it changed.

## What you need

- Packages: `@spinajs/cache-http`, `@spinajs/cache`, `@spinajs/http`, `@spinajs/authz-http` (it puts the caller's
  principal into `req.storage.Principal`, which the key reads; see
  [Principal resolution](../../authz-http/03-principal-resolution.md)).
- Nothing to configure: the replies go to the cache `default`, which exists without an entry in `cache.caches`.

## Steps

1. Put `@ResponseCache({ ttl, tags })` on the GET route. The default `scope` is `'principal'`: every signed-in caller
   gets entries of their own. Name in `tags` what the reply was built from.
2. Set the reply's own `Cache-Control`. `@spinajs/authn-http` marks every signed-in request `no-store` before the route
   runs, and a `no-store` reply is never stored; a `Cache-Control` the action sets replaces that value.
3. After each write, invalidate the same tags with `cache().invalidate(...)`.

```ts sample
import { Access, CurrentPrincipal } from '@spinajs/authz-http';
import { anyTag, cache } from '@spinajs/cache';
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, Body, Get, Ok, Param, Post, Query } from '@spinajs/http';
import type { Principal } from '@spinajs/principal';

interface Invoice {
  id: number;
  owner: string;
  total: number;
  status: 'open' | 'paid';
}

const invoices: Invoice[] = [];

@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('summary')
  @ResponseCache({ ttl: '5m', tags: [anyTag('invoice')] })
  @Access('invoice:read')
  public summary(@CurrentPrincipal() principal: Principal, @Query() status?: string) {
    const mine = invoices.filter((i) => i.owner === principal.id && (status === undefined || i.status === status));
    const total = mine.reduce((sum, i) => sum + i.total, 0);
    return new Ok({ count: mine.length, total }, { Headers: [{ Name: 'Cache-Control', Value: 'private, max-age=60' }] });
  }

  @Post(':id/pay')
  @Access('invoice:pay')
  public async pay(@Param() id: number, @Body() payment: { amount: number }) {
    const invoice = invoices.find((i) => i.id === id);
    if (invoice) {
      invoice.status = 'paid';
    }
    await cache().invalidate([anyTag('invoice')]);
    return new Ok({ id, paid: payment.amount });
  }
}
```

4. Try it: call `GET /invoices/summary` twice with the same credentials. The second call does not run `summary`. Call
   `POST /invoices/17/pay`, and the next `GET` runs the action again. `?status=open` and `?status=paid` are two entries:
   the URL with its query is part of the key.

## How it works

`@ResponseCache` mounts a route middleware that keeps the reply. The policy gate runs before it on every request,
so a caller whose permission was revoked is refused even when a reply is stored for them.

```mermaid
sequenceDiagram
  participant Client
  participant Policies
  participant ResponseCache
  participant Action
  Client->>Policies: GET /invoices/summary
  Policies->>ResponseCache: allowed
  ResponseCache->>ResponseCache: key from route, principal, URL, Accept and key parts
  alt stored and its tags unchanged
    ResponseCache-->>Client: stored reply, the action does not run
  else miss
    ResponseCache->>Action: run summary()
    Action-->>Client: JSON reply
    ResponseCache->>ResponseCache: store it under the tag versions read before the run
  end
```

- The key is a SHA-256 hash of the route, the scope, the principal (its type and id, ceiling, delegation,
  impersonator, companions, sign-in strength and tenant), the URL as sent, `Accept`, `x-data-transform`, the `vary` headers,
  the tenant and the language. The HTTP method is not in it, so a `HEAD` request is answered from a stored `GET` reply.
- Only a 200 JSON reply that sets no cookie and says neither `no-store` nor `no-cache` is stored. It keeps its body,
  `Content-Type`, `ETag` and the headers that describe the body (`Cache-Control`, `Content-Language`, `Link`, ...).
- Concurrent misses of one key in one process wait for the request that runs the action (at most
  `cache.http.waitTimeout`, 5 s) and then get its stored reply, so a burst runs the action once.
- Tags work as in [`@spinajs/cache`](../../cache/recipes/02-invalidate-on-change.md): `invalidate` moves the tags'
  versions, and an entry stored under an old version is a miss.

Details: [The key](../README.md#the-key), [What is stored](../README.md#what-is-stored),
[Concurrent requests](../README.md#concurrent-requests).

## Variations

- **Let the ORM invalidate.** With [`@spinajs/cache-orm`](../../cache-orm/README.md) and an `@Cacheable` model, every
  ORM write bumps `row:`, `part:` and `any:<table>` after its transaction commits
  ([Invalidation](../../cache-orm/02-invalidation.md)). A route tagged `anyTag('invoice')` is then dropped by every write
  to `invoice` without an `invalidate` call of your own.
- **Your own cache.** `@ResponseCache({ ttl: '5m', cache: 'responses' })` keeps the replies apart from other values.
  The name must be listed under `cache.caches`, or the application fails to start:

```json
{
  "cache": {
    "caches": { "responses": { "store": "MemoryCacheStore", "maxEntries": 10000 } }
  }
}
```

- **A slow store.** `cache.http.timeout` (250 ms) bounds every lookup and store; past it the request runs uncached and
  the route logs a warning.

## Pitfalls

- **Route middlewares go below `@ResponseCache`.** Decorators are mounted bottom-up. An inner route middleware written
  above it would not run on a stored reply, so the route is not answered from the store at all and the logger `cache`
  names the middleware. A `CacheControl` written above it fails the start.
- **No principal, no cache.** A per-principal request without an authenticated `req.storage.Principal` runs uncached
  and logs one warning. `@spinajs/authn-http` alone is not enough: `@spinajs/authz-http` resolves the principal. A page
  for visitors needs `scope: 'shared'` ([Share one cached reply between callers](02-share-one-reply-between-callers.md)).
- **Forgetting `Cache-Control` with authn-http.** Without the action's own header, every signed-in reply is `no-store`,
  nothing is stored and the logger `cache` warns once. `@Middleware(CacheControl, ...)` does not help: it keeps a
  `Cache-Control` already set.
- **Other headers are lost on a hit.** A header like `X-Total-Count` that the action sets is not stored, so do not cache
  a route whose clients read it. A [list reply](../../http/10-responses.md#list-replies) keeps its `Link`.
- **Checks inside the action are stored with the reply.** Rows filtered by the caller's access, or an
  `if (await authz.can(...))` branch, stay in the stored reply until `ttl` ends. Keep `ttl` as short as the delay you
  accept, or leave such a route uncached.
- **Tags are fixed per route.** `tags` is read when the decorator is applied, so it cannot name the caller's own rows.
  Use a table-wide tag such as `anyTag('invoice')`, or a tag of your own (`'pricing'`) that the write paths invalidate.

## See also

- [`@spinajs/cache-http`](../README.md)
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
- [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md)
- [Answer repeat requests with 304 before the action runs](03-answer-repeat-requests-with-304.md)
