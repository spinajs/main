---
name: using-cache
description: Use when a package keeps a computed value, query result or HTTP reply for later, invalidates one, adds a cache key, tag, scope or store, or must tell other processes that something changed (message bus).
---

# Cache a value, tell other processes about a change

For editing the packages themselves, read the `CLAUDE.md` of `cache`, `cache-orm`, `cache-http`, `cache-redis` or
`message-bus` instead. Do not write a module-level `Map`, a poll loop or a pub/sub client: one of these exists.

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| Keep the result of a computation | `wrap(key, { ttl, tags }, compute)` of a cache from `CacheService` | `cache/recipes/01-cache-a-computation.md` |
| Drop it when data changes | `rowTag`, `partTag`, `anyTag`, `bulkTag` on the value, `invalidate(tags)` after the write | `cache/recipes/02-invalidate-on-change.md` |
| Keep the rows of a select | `@Cacheable` on the model, `.cache()` on the select; ORM writes invalidate them | `cache-orm/01-reads.md` |
| Rows changed by raw SQL or another application | `CachedModelInvalidator` | `cache-orm/02-invalidation.md` |
| Keep the JSON reply of a GET route | `@ResponseCache` | `cache-http/README.md` |
| Another value the key must hold | `CacheScope` for every cache, `ResponseCacheKeyPart` for replies | `cache/README.md`, `cache-http/README.md` |
| Entries shared by all processes | Configuration of the application: `RedisCacheStore`, `TieredCacheStore` | `cache-redis/README.md`, `cache/01-bus-and-tiers.md` |
| Keep state in a service and drop it when another process changes the data | `MessageBus`: `publish(tags)`, `subscribe(listener, onGap)` | `message-bus/01-publish-and-listen.md` |
| A small bounded map inside one service | `LruTtlCache` or `BoundedMap` of `@spinajs/util` | skill `shared-helpers` |
| A message that must not get lost, or work done once | No cache and no bus: a job or an event | skill `using-queue` |

## Rules

- In a service, inject `CacheService` and call `this.Caches.cache('name')`. It is an `AsyncService`: a class that injects
  it resolves to a promise. `cache()` is for application code: without a second argument it reads the root container.
- A name other than `default` must be listed in `cache.caches`, in the configuration your package ships. An unlisted name
  throws at the first use, not at the start.
- The key holds everything the result depends on: arguments, tenant, language, the caller. A missing part gives one
  user's value to another, without an error. Build it with `hashKey(parts)`, from plain values, not from class instances.
- `@spinajs/tenancy-cache` adds the tenant of the current scope to every key. `onBefore` and `onAround` of a route
  middleware run outside that scope: enter it first (`docs/tenancy-cache/README.md`), or all tenants share the entry.
- Register a `CacheScope` or a `ResponseCacheKeyPart` as a class, in the root container. A factory or a `@NewInstance()`
  class is left out of the key without an error.
- Never put the result of a permission check, or rows filtered for one caller, under a key that other callers share.
  `.cache()` refuses a select with `.accessible()` or another principal scope.
- Give every value a `ttl` and the narrowest tags that cover what was read. Tags without a write that invalidates them
  leave the old value until `ttl` plus `swr` ends. Build a tag from a model key or column with `rowTagKey` and `tagValue`
  of `@spinajs/cache-orm`, or it differs from the tag a write drops.
- Invalidate after the commit: `driver.Transactions.afterCommit(() => ...)` of the ORM; without a transaction it runs at
  once. `wrap()` knows no transaction: inside one, read the database.
- Prefer `wrap()` to `get()` and `set()`: it reads the tag versions before it computes, so a value that a write overtakes
  is stored as already invalid, and it runs one computation for concurrent callers in this process. Never call `wrap()`
  for a key inside the `compute()` of that key, and give a slow `compute()` its own timeout.
- A tag only the value tells, such as the owner of a row read by its key: `lookup(key, options)`, then
  `fill(value, tags)`. Only a memory store keeps such a value.
- `delete(key)` does not reach the memory of other processes. Use a tag when that matters.
- A failing store is a miss, not an error. Code that is only correct while the cache answers is wrong.
- Store plain data. An instance of a class, such as a model or a `DateTime`, is refused with `CacheValueNotSerializable`.
- A bus listener can hear one message twice, and hears every tag of the application: be idempotent, use a tag prefix of
  your own. On `onGap` drop everything that a message could have changed, and only in this process: a `publish()` there
  empties every other process too.
- `publish()` rejects when the transport refuses. Decide in the caller whether the change may go on without it. Publish
  after the commit: a rollback does not take back a message sent over Redis.
- A route middleware that shapes the reply for the caller declares `static readonly PerPrincipalReply = true`, so that a
  shared reply cache refuses it. Write middleware decorators below `@ResponseCache`. An `onAfter` that wraps or changes
  data skips `ctx.response instanceof ReplayedResponse`, or it runs twice on one body; a filter runs again.
- With `@spinajs/authn-http` a reply to a signed-in caller is `no-store`, so `@ResponseCache` does not store it, and
  `@Middleware(CacheControl)` does not change that: set `Cache-Control` in the headers of the reply. The `vary` of
  `CacheControl` is not in the key; name the header in `vary` of `@ResponseCache` too.
- `@ResponseCache` keeps what the action decided: after a right is revoked, a stored reply still holds the old rows until
  it ends. Policies do run on every request.

Test it with the in-memory defaults; no Redis is needed. Set `cache.ttlJitter` to `0` when a test measures a `ttl`. For
two processes in one test see `docs/message-bus/recipes/01-test-two-processes.md`.
