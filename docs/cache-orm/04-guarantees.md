# What the cache guarantees under faults

A cached read answers what the same read answers without the cache (`@spinajs/testing-orm/cache-transparency`
checks it on every pull request). When something breaks, a stale answer can appear; this page states how long it
can live. `packages/cache-orm/test/faults/` checks every row with `@spinajs/simulation`, except a writer that dies between a write and its log row (second row), whose
test arrives with the shared-tier fault suite.

| Fault | `DbTagBus` (the default) | in-process or pub/sub bus |
|---|---|---|
| A replica is cut off while a write commits | stale until that replica's next tail (`cache.orm.tagLog.pollMs`) | stale until the entry's TTL: the message is lost |
| The writer dies after its commit, before it applied its own bumps (or published them) | stale on other replicas until their next tail; the restarted writer re-reads the log of the last lag window. A write outside a transaction appends its log row in a second statement: a writer that dies between the two leaves the other replicas stale until the entry's TTL | stale until the entry's TTL on every replica |
| A read replica of the database lags | a miss within `cache.orm.replicaGuardMs` after a bump reads the primary, so no entry is older than the replica; a lag longer than that window can store old rows until the TTL | same |
| The shared tier (`TieredCacheStore`'s lower tier) is down | no read or write fails: reads are answered from the replica's memory tier or the database, and a replica that heard the write never serves an entry from before it. A replica that stayed up and heard the write keeps the bump the tier refused and sends it before it uses the tier again: it never reads an entry from before the write. A replica that was not running for the whole outage (started or restarted during or after it) kept nothing: until a replica that kept the bump has used the tier, it can read such an entry as valid and copy it into its memory tier, at most until the entry's TTL | same |

Every entry has a TTL, capped by `cache.maxTtl` (one hour by default), and ends at most `cache.maxTtl` after the
tag versions it holds were read: it is the bound of every fault that the bus, the tag log or a kept bump cannot
repair, among them a shared tier restored to an earlier state (a failover to a lagging replica, an older snapshot),
which brings old versions back together with the entries that hold them.

## Running the fault suite

```bash
cd packages/cache-orm
CACHE_FAULT_SEEDS=50 CACHE_FAULT_FIRST_SEED=1000 npx ts-mocha -p tsconfig.json --exit --timeout 0 "test/faults/*.test.ts"
```

A failing seed is named in the error; rerun it alone with `CACHE_FAULT_SEEDS=1 CACHE_FAULT_FIRST_SEED=<seed>`.
