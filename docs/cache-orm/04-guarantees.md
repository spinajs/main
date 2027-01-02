# What the cache guarantees under faults

A cached read answers what the same read answers without the cache (`@spinajs/testing-orm/cache-transparency`
checks it on every pull request). When something breaks, a stale answer can appear; this page states how long it
can live. `packages/cache-orm/test/faults/` checks every row with `@spinajs/simulation`.

| Fault | `DbMessageTransport` (the default) | in-process or pub/sub transport |
|---|---|---|
| A replica is cut off while a write commits | stale until that replica's next tail (`cache.orm.tagLog.pollMs`) | stale until the entry's TTL: the message is lost |
| The writer dies after its commit, before it applied its own bumps (or published them) | stale on other replicas until their next tail; the restarted writer re-reads the log of the last lag window. A write outside a transaction appends its log row in a second statement: a writer that dies between the two leaves the other replicas stale until the entry's TTL | stale until the entry's TTL on every replica |
| A read replica of the database lags | a miss within `cache.orm.replicaGuardMs` after a bump reads the primary, so no entry is older than the replica; old rows can be stored until the TTL when the lag is longer than that window, or when more than 50,000 other tags were bumped since (the process remembers the last 50,000) | same |
| The shared tier (`TieredCacheStore`'s lower tier) is down | no read or write fails: reads are answered from the replica's memory tier or the database, and a replica that heard the write never serves an entry from before it. A replica that stayed up and heard the write keeps the bump the tier refused and sends it before it uses the tier again: it never reads an entry from before the write. A replica that was not running for the whole outage (started or restarted during or after it) kept nothing: until a replica that kept the bump has used the tier, it can read such an entry as valid and copy it into its memory tier, at most until the entry's TTL | same |
| The shared tier lost a tag's version (eviction, expiry, a flush) | none: an entry that holds the lost version is a miss, and the tag gets a version nobody had before | same |

Every entry has a TTL, capped by `cache.maxTtl` (one hour by default), and ends at most `cache.maxTtl` after the
tag versions it holds were read: it is the bound of every fault that the bus, the tag log or a kept bump cannot
repair, among them a shared tier restored to an earlier state (a failover to a lagging replica, an older snapshot),
which brings old versions back together with the entries that hold them.

## What the suite must see fail

Each bound above is a test, and beside it a test runs the same case on a deliberately broken cache, store or bus
and must see the bound broken: a cache, or a cache service, that invalidates only the stores it has read through, a
shared tier that reads a lost version as `0`, one whose tokens start again after a restart, a client of the shared
tier that says a bump is done before the tier has it, one that reports a refused bump as taken, a bus that loses
messages, a cache that keeps entries past their TTL (also the copy a restarted replica took during an outage), a
write that returns before its own invalidation reached the cache. A change that makes the suite blind to one of
them fails the pull request that makes it.

## What the suites do not prove

- Two processes that read a tag without a version at the same moment get one token: in one process two readers
  cannot interleave, so this suite proves the single-process case only. The race is proved for Redis by the server
  suite of `@spinajs/cache-redis` (two connections). It runs against a Redis named by
  `CACHE_REDIS_URL`: the workflow `cache-redis.yml` gives it a Redis service on every pull request that changes
  `packages/cache` or `packages/cache-redis`, and fails a run that skipped itself; anywhere else it is reported
  as pending.
- Two processes that invalidate one tag at the same moment are not raced by any test, here or on Redis (the Redis
  test races two first readers, not two bumps). It is safe by construction: every bump writes a token nobody had
  (the memory store in one step, Redis in one script with a random part), so neither bump can undo the other.
- Every run reads as one tenant and one user. Whether a cached answer of one tenant or user can reach another (a key
  without the tenant's scope, or a kept statement that is filtered for a user) cannot show here. Other tests hold it:
  `packages/tenancy-cache/test/scope.test.ts` (the tenant's cache scope),
  `packages/cache-orm/test/refusals.test.ts` (a statement scoped to the user is not cached) and
  `packages/authz-orm/test/lists/principal-scope.test.ts` (authz marks every statement it filters).
- An entry written after nothing of `cache.maxTtl` is left is tested on a miss's fill and on `wrap()`, not on the
  refresh of a stale entry: a refresh that correctly stores nothing leaves the test nothing to wait for. All three
  ways end in the cache's one write, which makes the cut.
- A commit that the database made but whose answer was lost (the connection broke during `COMMIT`) is not injected. The
  write fails for its caller, the tag log tells every other process, and the writer keeps its own old entries until their
  TTL.
- A shared tier restored to an earlier state (a failover to a lagging replica, an older snapshot) is not injected:
  no store of these suites can be restored. Its bound is `cache.maxTtl` after the write.
- Raw SQL followed by a call of `CachedModelInvalidator` (forgetting the call leaves entries stale until their
  TTL), reads with `consistency: 'strict'`, explicit `tags` on a statement the cache cannot describe, soft-deleted
  models, a declared junction written through `sync()` and a model on a second connection are not generated; the
  suites of `@spinajs/cache-orm` test them on their own.
- The fault world's shared tier is a second memory store, not Redis.
- More than 10,000 bumps refused by one store: no seed writes that often; the bound is `cache.maxTtl`.
- The shared tier's breaker never stays open in the fault world: it tries the tier on every call. Its open state
  (strict misses, eventual serves the memory tier, bumps still reach the shared tier) is tested by
  `@spinajs/cache` (`test/tiered-store.test.ts`).

## Running the fault suite

```bash
cd packages/cache-orm
CACHE_FAULT_SEEDS=50 CACHE_FAULT_FIRST_SEED=1000 npx ts-mocha -p tsconfig.json --exit --timeout 0 "test/faults/*.test.ts"
```

A failing seed is named in the error; rerun it alone with `CACHE_FAULT_SEEDS=1 CACHE_FAULT_FIRST_SEED=<seed>`.
