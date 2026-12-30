# @spinajs/cache

For editing this package. Behaviour and API: [docs/cache/README.md](../../docs/cache/README.md); read
[01-bus-and-tiers](../../docs/cache/01-bus-and-tiers.md) before changing a store, a bump or the breaker. A mistake here
serves an old value, or another tenant's, without any error.

## Test

From `packages/cache`, one file or one test; none needs a live service:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `test/support/processes.ts` runs several "processes": child containers on one wire and one shared tier.
- Fake `Date` only (`toFake: ['Date']`): a faked `setImmediate` hangs `drain()`. Set `ttlJitter: 0`, or TTLs are random.

## Invariants

- **Read the tag versions before the value is computed, and store under that reading.** Versions read at the write make
  a value from before an invalidation valid after it.
- **A version is never handed out twice, and a missing one never matches.** A fixed start value such as `0` would match
  an old entry again after a restart or an eviction.
- **A lifetime counts from that reading, not from the write** (`save()`). `cache.maxTtl` bounds what a lost bump leaves
  stale, and `MemoryCacheStore` and `RefusedBumps` forget after it.
- **Bumps go around the breaker, and a refused bump blocks the store until it was sent.** A skipped bump leaves entries
  valid for every process on that store. `GuardedStore` opens the store and holds this rule, also for a bump that came
  while the store could not be opened: call a store that can fail through it, never directly.
- **`bump` and `delete` of `TieredCacheStore` clear the upper tier before and after the lower one**, and a read copies up
  only while `epoch` did not move and the upper tier still holds what it held, with the entry's own `storedAt`. Otherwise
  the upper tier keeps what was removed.
- **A computation is joined by key and versions, and only the newest one of a key stores** (`SingleFlight`). By key alone, a
  caller that comes after an invalidation gets the value from before it. `set` and `delete` make a running one forgotten.
- **A store failure is a miss; misuse throws.** Check options and run `CacheCodec.encode()` before
  `GuardedStore.call()`, or a wrong value or setting disappears as a miss.
- **A log line that fails never becomes a cache error.** `@Logger` can throw, for example when its configuration names an
  unknown target, and the first line is often written during an outage. Guard a line whose throw
  would reach the caller or another subscriber, as `GuardedStore.warn()` does.
- **`CacheService` is a `BusMember`**, so it runs before the first message goes out: a process that only publishes must
  drop the tags in a shared store too, when no other process is there to do it.
- **`CacheService` keeps hearing the message bus after its `dispose()`**, until the bus ends: a request finished during the
  shutdown must drop its tags in a shared store.
- **`CacheService` hears the message bus and the `TagBus`, and nothing may travel on both**: it would drop a tag twice,
  the second time after the value was cached again.
- **A bump's stamp is unique in the process, and no `TagBus` changes it**:
  `authn-cache`, `authz-cache` and `tenancy-cache` recognise their own bumps by it.
- **No key, tag, tenant or unlisted cache name becomes a metric label**: each would be a new time series.

## Where a change reaches further

- **`CacheKeys`, and `stableEncode` and `sha256` of `@spinajs/util` behind it**: every stored key changes and
  shared stores miss once. `hash-key.test.ts` locks the format; `docs/tenancy-cache/README.md` prints a key.
- **A member of `CacheStore`, `CacheEntry` or `TagBus`**: `cache-redis` (`entry.ts` is a stored format), `DbTagBus` of
  `cache-orm`, and stores and buses of applications. Give a new member a default.
- **Methods of `NamedCache` and `CacheService`**: `cache-orm/test/faults` and `test/races` override them by name. The
  container makes a `NamedCache` (`resolve(NamedCache, [name, host])`); one made with `new` has no configuration.
- **A metric, label or `op`**: `docs/cache/02-metrics-and-traces.md`, and `cache-orm`, which counts under these names.

## Old patterns

They break the rules of `using-log`, `using-configuration` and `using-di`. Do not copy or extend them:
the counter in `bumps.ts`, the rank list in `bus.ts`.
