# Tags and validators

A route marked `@ResponseCache` answers a request that already holds the current reply with `304 Not Modified`, without
running the action. By default it keeps the reply; `store: 'validator'` keeps only the `ETag` of the reply.

## The ETag and 304 before the action

A JSON reply carries the `ETag` Express computes from its bytes (`http.etag`, weak by default), or one the route sets
itself. A route marked `@ResponseCache({ store: 'validator', tags })` keeps that `ETag` under its `tags`, a few hundred
bytes per key. A later request whose `If-None-Match` names it is answered 304 before the action runs, while none of
those tags was invalidated and the `ttl` has not ended. The policies run first, on every request, and the 304 goes out
through the reply pipeline: the `onAfter` hooks of the middlewares entered before it run on it (`CacheControl` sets its
header). The 304 carries the `Cache-Control` the route set on its reply, as a full reply would: a `no-store` that
`@spinajs/authn-http` set before the route, for a signed-in caller, stays only when the route sets none of its own.

```ts
@Get(':id/report')
@ResponseCache({ ttl: '10m', store: 'validator', tags: ['any:report'] })   // keeps only the ETag
@Middleware(CacheControl, 0)
public async report(@Param() id: number) { /* a large body */ }
```

A client is told 304 only for the bytes the route sent under the same key while its tags kept their versions. Anything
else the reply depends on (the clock, a header not in `vary`, a check the action makes itself) is answered 304 for at
most the `ttl`, as a stored reply is served; when a run of the action gives another `ETag` than the kept one, the kept
one is dropped. The same body has the same `ETag` on every replica and after a restart.

`If-None-Match` is compared as Express compares it: the weak and the strong form of a tag match, a list matches when one
of its tags does, and `*` matches any kept `ETag`. A request with `Cache-Control: no-cache` gets no 304 before the
action: with `store: 'validator'` the action runs, and a route that keeps bodies still answers the stored one. When
nothing is kept for the key (after the `ttl`, a restart, on another replica) the action runs, Express answers the 304
after it, and the `ETag` is kept for the next request. Nothing is kept, and only Express's 304 after the action remains,
for a route that names no `tags` and reports no read (below), with `http.etag: false` and no `ETag` of the route's own,
for an `ETag` that is not a well-formed entity-tag, and for a reply the response cache would not store
([What is stored](README.md#what-is-stored)): with `@spinajs/authn-http`, a signed-in caller's reply says
`Cache-Control: no-store` unless the route sets its own, and the route logs one warning. The key is the stored reply's
([The key](README.md#the-key)) under a prefix of its own; a request that gets no stored reply gets no `ETag` kept either.

The document of `@spinajs/http-swagger` shows the `ETag` header and the 304 of every route marked `@ResponseCache`,
whichever `store` it uses.

## Stored bodies

A route without `store: 'validator'` keeps its JSON reply together with its `ETag`. Every hit reads the stored body and
sends it through the reply pipeline; when the client's `If-None-Match` names the `ETag` of the reply that comes out,
Express answers 304 without a body. For very large bodies, `store: 'validator'` saves reading them for a 304.

The stored body takes the tags the action reported besides the named ones, and what keeps no `ETag` (below) is not
stored as a body either; a route whose action reports nothing keeps its body under its named `tags`. A refresh of
a stale reply (`swr`) is stored under the tags its own run reported.

## A reply shaped per caller

A route on which a middleware that shapes the reply per caller is mounted (`static PerPrincipalReply = true`, as the
field filter of `@Access(…, { fields: 'filter' })` declares), on the route, on its controller or in
`http.routes.middlewares`, is never answered from a kept `ETag`, and none is kept for it: with `store: 'validator'` the action and the
filter run, and Express answers 304 after them only when the caller's bytes did not change. A caller who lost a field
gets the reply without it at once. A stored body goes through the filter on every hit. Written above `@ResponseCache`, such a middleware keeps the route from being answered
early at all ([A stored reply on its way out](README.md#a-stored-reply-on-its-way-out)).

A middleware of the application that rewrites the reply in `onAfter` from something outside the key and the tags
declares the same member; otherwise its callers are told 304 for a body it would now rewrite, for at most the `ttl`,
and nothing is logged. A server middleware of the application that does so declares the member too; the validator then
answers no route before the action. One that does not declare it is not seen: wherever the validator answers before the
action, its callers are told 304 for a body it would now rewrite, for at most the `ttl`, and nothing is logged.

## Reads the action reports

`req.storage.responseReads` holds the reads of the running request (`ResponseReads`), set before the action runs. Code
inside the action that knows what the reply read reports it with `record({ tags, untracked, opaque, principalScoped,
uncommitted })`, and the `ETag` is kept under those tags too. A reported read filtered by who is asking
(`principalScoped`) keeps nothing, also when the route names `tags`, and the route logs one warning; a read in a
transaction the action opened (`uncommitted`) keeps nothing either, without a warning. Without named `tags`, a
reported read the reporter could not describe (`opaque`, `untracked`, or a select counted with `selectStarted()` and
never recorded) keeps nothing; named `tags` are the author's word for those. A tag invalidated between its first
report and the moment the `ETag` is kept keeps nothing.
`record()` waits for the store at most `cache.http.timeout`, then returns, and nothing is kept for that request.
The versions of the named `tags` are read before the action runs, also bounded by `cache.http.timeout`.

| Method of `ResponseReads` | What it reports |
|---|---|
| `record(read)` | What one read covers. Await it before the rows are read: it reads the versions of the tags first |
| `selectStarted()` | A read began. One that no `record()` follows keeps nothing, unless the route names `tags` |
| `fail()` | A read could not be described: nothing is kept, also when the route names `tags` |
| `scopedByPrincipal()` | A read that gets no `record()` was filtered by who is asking: nothing is kept, also when the route names `tags` |

## Tags from the ORM

With `import '@spinajs/cache-http/orm'` in the app entry, next to `import '@spinajs/cache-orm'`, a route marked
`@ResponseCache` learns its tags from the ORM selects its action runs. Each select reports the rows, partitions or tables
it reads as the `row:`, `part:`, `any:` and `bulk:` tags of `@Cacheable` models, and the version of each tag is read
before the select reads its rows. A write through the ORM bumps those tags after its commit, so the next request runs the
action again. The module registers `ResponseReadCollector`, the result cache of `@spinajs/cache-orm` with the collector
added; import it before the Orm boots and register no other `QueryResultCache`.

```ts
import '@spinajs/cache-orm';
import '@spinajs/cache-http/orm';

@Get(':id/invoices')
@ResponseCache({ ttl: '10m', store: 'validator' })   // tags: the rows and partitions the action reads
public async invoices(@Param() id: number) {
  return Invoice.where('customer_id', id);
}
```

Nothing is kept for the request (no `ETag`, no stored body) when one of these holds. The response cache counts
`cache.skip{layer: 'http'}` with the reason:

| Reason | When |
|---|---|
| `unseen` | a select skipped the result cache: `executeSql`, `onPrimary()`, a row lock, a stream, a sub-select (`whereIn` / `whereExist` with a query), or a select that loads relations for one of these |
| `opaque` | a select holds a raw fragment or a relation callback |
| `untracked` | a select read the table of a model that is not `@Cacheable` |
| `principal` | a select was filtered by who is asking (`.accessible()`, `.withAccess()`, `.withFields()`, `.within()`), also one that skipped the result cache and also when the route names `tags`; logged once per route |
| `uncommitted` | a select ran inside a transaction, also one that wrote nothing |
| `moved` | a tag was bumped while the action ran |
| `empty` | the action ran no ORM select and the route names no `tags` |
| `failed` | the store or the collector failed, or the store did not answer within `cache.http.timeout` |

Named `tags` on the decorator are the author's word for the first three: they are added to the collected tags and the
response is kept. When a tag of a select was bumped within `cache.orm.replicaGuardMs`, the select reads the primary.

### Reads nothing sees

The collector sees statements a query builder runs. It does not see a raw call on a driver, a value answered by
`@spinajs/cache` (`cache().get()`, a `wrap()` whose value was already stored), or anything that is not the ORM (a file,
another service). A route that reads one of these names the tags of that data in `tags`; otherwise its reply is kept
under the tags of its other selects only and outlives a change of that data until the `ttl`.
