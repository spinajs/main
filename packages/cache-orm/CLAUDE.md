# @spinajs/cache-orm

For editing this package. Behaviour and API: [docs/cache-orm/README.md](../../docs/cache-orm/README.md). Read
[04-guarantees](../../docs/cache-orm/04-guarantees.md) before changing the way from a write to an invalidation. A
mistake here throws nothing: readers get old rows until the TTL, or the rows of another user.

## Test

From `packages/cache-orm`, one file or one test: `npx mocha test/<file>.test.ts --grep "<name>" --bail`.
Boot with `bootCacheApp()` and `seed()` from `test/support/app.ts`; `test/fixture.ts` serves the read-set tests.
`bootCacheApp()` makes the tag log poll once an hour: call `poll()` of `DbMessageTransport` to read what another process
wrote. `otherTransport()` gives the transport of a second process: never `new`, its fields are injected.
`test/servers` needs live MySQL and Postgres: `cache-orm.yml` runs it in CI, elsewhere it skips itself without them.
`test/transparency/*.prop.ts` and `test/faults` run many seeds: run one test of them by name.

## Invariants

- **When in doubt, bump the whole table.** A write whose key, count or partition is not known for certain returns
  `blindTags()`. A tag too many costs a miss, a missing tag is a stale answer.
- **Every way `SelectCachePlanner` plans a select checks `query.Context.principalScopes`**, also when the author named
  tags. The user is not in the key: without the check one user gets the rows of another.
- **A statement class that `isTransparent()` in `read-set.ts` does not know is opaque.** Add a new ORM statement there
  only when it reads nothing but columns of its own table.
- **Reads and writes render a value through `tagValue()` only**, and a value in its database form (insert payload,
  reported key, captured row) through `modelValue()` first. The text is stored in `cache_tag_log` and in shared caches:
  after a change of it, old and new processes miss each other's writes during a rolling deploy.
- **The tag versions are read before the select runs** (`OrmQueryResultCache.read`). Read later, an entry with old rows
  counts as valid.
- **Tags are appended in the writer's transaction and delivered after its commit.** An append that fails there fails the
  transaction. `WriteTagPublisher` takes the bus from `driver.Container` and sends with `publishThrough()`, or a write
  on a second connection would be logged on `tagLog.connection`, outside its transaction.
- **`CacheInvalidationMiddleware` stays first of the after hooks** (`order = -1000`): a hook that throws before it
  leaves a committed write without its bump.
- **Replace `query.Context.cache` and `cacheCapture`, never edit them**: a clone shares the object.
- **The poll timer of `TagLogTail` starts in the `DETACHED` async resource.** Started where the first subscriber stands,
  it polls inside that request's transaction.
- **The tail and `CacheTagLog.prune()` leave out connections added at run time** (`Lifecycle.Deferred`), unless a
  cacheable model or `tagLog.connection` names one: a tenant's connection refuses a statement without its tenant.
- **`RecentBumps` starts with `CacheService`** (the `di.resolved` listener in `recent.ts`). Started at its first use, it
  misses the bumps before it, and a miss right after them may store the rows of a lagging replica.

## Where a change reaches further

- **A new or changed refusal of `.cache()`, `@Cacheable` options, the `@spinajs cache-query` tag**: the compiler reads
  them in `cache-queries.ts` and `cache-models.ts` (`packages/compiler/src/extractors`) and repeats the refusals as
  `CACHE005`, in the same order. Docs page 01 lists them.
- **`DbMessageTransport`** also carries what `authn-token`, `authn-keys`, `authz-cache` and `tenancy-cache` publish on
  the bus.
- **`OrmQueryResultCache`** has a subclass in `cache-http`. It also calls `SelectCachePlanner.describe()` and
  `CacheableModels.readTags()`, and checks `principalScopes` itself.
- **The migration**: applications subclass it per connection, so a new column is a new migration they subclass as well.
