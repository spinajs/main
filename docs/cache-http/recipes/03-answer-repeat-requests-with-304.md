# Answer repeat requests with 304 before the action runs

A client that already holds a large report sends `If-None-Match` with its `ETag`. Express answers `304 Not Modified`
only after the action rebuilt the whole report to compare the bytes. `@ResponseCache` keeps the `ETag` under the
route's tags and answers the 304 before the action runs; with `store: 'validator'` it keeps only that `ETag`, a few
hundred bytes per key, instead of the body.

## When to use

- A GET route returns a large JSON body that changes rarely, and clients revalidate it often (a browser with
  `max-age=0`, a mobile app that polls).
- The body is too large to keep in the cache for every caller, but building it is expensive.
- You want the 304 to cost a policy check and one cache read, not a run of the action.

## What you need

- Packages: `@spinajs/cache-http`, `@spinajs/cache`, `@spinajs/http`
- `http.etag` left on (the default): Express computes the `ETag` from the reply's bytes. A route may also set its own.
- `tags` on the route, or reads the action reports: without either, nothing is kept.

## Steps

1. Add `store: 'validator'` and the tags the body depends on.
2. Let the reply say `Cache-Control: private, max-age=0`: the browser keeps the body but revalidates it on every use.
   With `@spinajs/authn-http`, a signed-in reply needs a `Cache-Control` of its own, or it stays `no-store` and keeps
   nothing.

```ts sample
import { Access, CurrentPrincipal } from '@spinajs/authz-http';
import { anyTag, cache } from '@spinajs/cache';
import { ResponseCache } from '@spinajs/cache-http';
import { BaseController, BasePath, Get, Ok, Param, Post } from '@spinajs/http';
import type { Principal } from '@spinajs/principal';

interface ReportRow {
  month: string;
  revenue: number;
}

const rows = new Map<number, ReportRow[]>();

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get(':id')
  @ResponseCache({ ttl: '10m', store: 'validator', tags: [anyTag('report')] })
  @Access('report:read')
  public report(@Param() id: number, @CurrentPrincipal() principal: Principal) {
    return new Ok(
      { id, requestedBy: principal.id, rows: rows.get(id) ?? [] },
      { Headers: [{ Name: 'Cache-Control', Value: 'private, max-age=0' }] },
    );
  }

  @Post(':id/rebuild')
  @Access('report:rebuild')
  public async rebuild(@Param() id: number) {
    rows.set(id, [{ month: '2026-11', revenue: 1200 }]);
    await cache().invalidate([anyTag('report')]);
    return new Ok({ id, rebuilt: true });
  }
}
```

3. Try it:

```sh
curl -si -H 'authorization: Bearer <token>' localhost:3000/reports/7 | grep -i etag
# ETag: W/"1f4-..."
curl -si -H 'authorization: Bearer <token>' -H 'if-none-match: W/"1f4-..."' localhost:3000/reports/7
# HTTP/1.1 304 Not Modified, and report() did not run
```

   After `POST /reports/7/rebuild` the same `If-None-Match` runs the action again and gets the new body with a new
   `ETag`.

## How it works

- On the first request the action runs, Express sets the `ETag`, and the validator keeps it under a key derived
  from the reply's key ([The key](../README.md#the-key)) and the tag versions it read before the action ran.
- On a later request with `If-None-Match`, the policies run first, then the validator reads the kept `ETag`. While the
  tags keep their versions and `ttl` has not ended, a matching tag gets 304 through the reply pipeline, so the
  `onAfter` hooks of middlewares entered before it (a `CacheControl`) still set their headers.
- No match, nothing kept (a restart, another replica, after `ttl`), or `Cache-Control: no-cache` on the request: the
  action runs, Express answers 304 itself when the bytes did not change, and the new `ETag` is kept.
- The same body has the same `ETag` on every replica and after a restart: once the action has run there again, the
  client's `ETag` matches.

Details: [Tags and validators](../01-tags-and-validators.md).

## Variations

- **Keep the body too.** Without `store` (the default `'body'`), the route stores its reply and the validator still
  runs in front of it: a client with the current `ETag` gets 304 without the stored body being read. On a route with a
  middleware that has an `onAfter` hook (`CacheControl`, a field filter), the stored body is replayed through those
  hooks and Express answers the 304 from it, still without running the action.
- **Shared reports.** `scope: 'shared'` with `sharedBecause` keeps one `ETag` for every caller, under the rules of
  [Share one cached reply between callers](02-share-one-reply-between-callers.md).

## Pitfalls

- **A route with no `tags` keeps nothing.** Name the tags, or nothing beyond Express's own 304 after the action
  remains.
- **A reply shaped per caller is never answered early.** On a route with a middleware that declares
  `static PerPrincipalReply = true` (the field filter of `@Access(..., { fields: 'filter' })`), the action and the
  filter always run, so a caller who lost a field gets the reply without it at once.
- **Your own `onAfter` that rewrites the body.** A route middleware that changes the reply from something outside the
  key and the tags must declare `static PerPrincipalReply = true` too; otherwise clients are told 304 for a body it
  would now rewrite, for at most `ttl`, and nothing is logged.
- **Checks inside the action.** A 304 for a body built under a permission the caller has since lost is answered until
  `ttl` ends. The policies still run on every request; keep `ttl` short for a reply that a check inside the action
  shapes.
- **Validation costs store reads.** On a body route with `tags`, a miss makes three more `versions` reads and one more
  `get` than the body cache alone, and every hit one more `versions` read.

## See also

- [Tags and validators](../01-tags-and-validators.md)
- [ETag and 304 in `@spinajs/http`](../../http/10-responses.md#etag-and-304)
- [Cache a route's reply per user and drop it after writes](01-cache-a-route-per-user.md)
