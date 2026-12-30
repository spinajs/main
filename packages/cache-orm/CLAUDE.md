# @spinajs/cache-orm

For editing this package. Behaviour and API: [docs/cache-orm/README.md](../../docs/cache-orm/README.md). Read
[04-guarantees](../../docs/cache-orm/04-guarantees.md) before changing the way from a write to an invalidation. A
mistake here throws nothing: readers get old rows until the TTL.

## Test

From `packages/cache-orm`, one file or one test: `npx mocha --no-config --extension ts --timeout 30000
--node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<file>.test.ts
--grep "<name>" --bail`.
Boot with `bootCacheApp()` and `seed()` from `test/support/app.ts`; `test/fixture.ts` serves the read-set tests.
`otherProcess()` gives the `DbTagBus` of a second process, `otherTransport()` its `DbMessageTransport`: never `new`, their
fields are injected.
`bootCacheApp()` makes the tag log poll once an hour: call `poll()` of `DbTagBus` or `DbMessageTransport` to read what
another process wrote. `heard(app)` records the tags this process hears on either bus.
`test/servers` needs live MySQL and Postgres. `test/transparency/*.prop.ts` and `test/faults` run many seeds: run one
test of them by name.

## Invariants

- **When in doubt, bump the whole table.** A write whose key, count or partition is not known for certain returns
  `blindTags()`. A tag too many costs a miss, a missing tag is a stale answer.
- **A statement class that `isTransparent()` in `read-set.ts` does not know is opaque.** Add a new ORM statement there
  only when it reads nothing but columns of its own table.
- **Reads and writes render a value through `tagValue()` only**, and a value in its database form (insert payload,
  reported key, captured row, statement without a model) through `modelValue()` first: tags name the model's value. The
  text is stored in `cache_tag_log` and in shared caches: a change makes old and new processes miss each other's writes
  during a rolling deploy.
- **The tag versions are read before the select runs** (`OrmQueryResultCache.read`). Read later, an entry with old rows
  counts as valid.
- **Tags are appended in the writer's transaction and delivered after its commit.** An append that fails there fails the
  transaction. Outside a transaction it is counted only: the write has committed. `WriteTagPublisher` takes the bus from
  `driver.Container` and sends with `publishThrough()`, or a write on a second connection would be logged on `tagLog.connection`.
- **`CacheInvalidationMiddleware` stays first of the after hooks** (`order = -1000`): a hook that throws before it
  leaves a committed write without its bump.
- **Replace `query.Context.cache` and `cacheCapture`, never edit them**: a clone shares the object.
- **The poll timer of `TagLogTail` starts in the `DETACHED` async resource** and calls `unref()`. Started where the first
  subscriber stands, it polls inside that request's transaction.
- **Every reader of the log has its own `TagLogTail`** (`@NewInstance`): a shared one would give each row to one of them.
- **The tail and `CacheTagLog.prune()` leave out connections added at run time** (`Lifecycle.Deferred`), unless a cacheable
  model or `tagLog.connection` names one: a tenant's connection refuses a statement without its tenant, and its log is
  the one of its base connection.
- **A row with `MESSAGE_STAMP` is a message, any other a bump**, and each reader skips the rows of the other.
- **`RecentBumps` starts with `CacheService`** (the `di.resolved` listener in `recent.ts`). Started at its first use, it
  misses the bumps before it, and a miss right after them may store the rows of a lagging replica.

## Where a change reaches further

- **A new or changed refusal of `.cache()`**: the compiler repeats them as `CACHE005`
  (`packages/compiler/src/extractors/cache-queries.ts`) in the same order, and docs page 01 lists them.
- **`@Cacheable` options and the `@spinajs cache-query` tag above `.cache()`**: `cache-models.ts` and
  `cache-queries.ts` of the compiler read them.
- **The tag log**: `authn-cache`, `authz-cache` and `tenancy-cache` send their changes through it (`DbMessageTransport`).
- **`CacheTagLog`** is used by a test of `authz-cache`; **`OrmQueryResultCache`** has a subclass in `cache-http`.
