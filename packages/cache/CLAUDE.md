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
  a value from before an invalidation valid after it. Tags given to `fill()` were not read before, so they count only
  while `CacheStore.epoch` has not moved since the lookup.
- **A version is never handed out twice, and a missing one never matches.** A fixed start value such as `0` would match
  an old entry again after a restart or an eviction.
- **`cache.maxTtl` counts from that reading, a `ttl` from the write** (`save()`). The cap bounds what a lost bump leaves
  stale, and `MemoryCacheStore` and `RefusedBumps` forget after it.
- **Bumps go around the breaker, and a refused bump blocks the store until it was sent.** A skipped bump leaves entries
  valid for every process on that store. `GuardedStore` opens the store and holds this rule, also for a bump that came
  while the store could not be opened: call a store that can fail through it, never directly.
- **`bump` of `TieredCacheStore` clears the upper tier before and after the lower one, `delete` after it**, and a read
  copies up only while `epoch` did not move and the upper tier still holds what it held, with the entry's own
  `storedAt`. Otherwise the upper tier keeps what was removed.
- **A computation is joined by key and versions, and only the newest one of a key stores** (`SingleFlight`). By key
  alone, a caller that comes after an invalidation gets the value from before it. `set` and `delete` make a running one
  forgotten.
- **A store failure is a miss; misuse throws.** Check options and run `encodeValue()` before
  `GuardedStore.call()`, or a wrong value or setting disappears as a miss.
- **`CacheService` is a `BusMember`, and `apply()` bumps every configured cache, opened here or not.** A process that
  only publishes must drop the tags in a shared store too, when no other process is there to do it.
- **`CacheService` keeps hearing the message bus after its `dispose()`**, until the bus ends: a request finished during
  the shutdown must drop its tags in a shared store.
- **No key, tag, tenant or unlisted cache name becomes a metric label**: each would be a new time series.

## Where a change reaches further

- **`CacheKeys` and `hashKey`**: every stored key changes and shared stores miss once. `hash-key.test.ts` locks the
  format of `hashKey`; the READMEs of `docs/tenancy-cache` and `docs/cache-redis` print a key.
- **A member of `CacheStore` or `CacheEntry`**: `cache-redis` (`entry.ts` is a stored format), and stores of
  applications, which follow `docs/cache/03-write-a-store.md`. Give a new member a default.
- **Methods of `NamedCache`, `CacheService` and `MemoryCacheStore`**: `cache-orm/test/faults` and `test/races` override
  them by name, and `testing-orm` ships a subclass of the store. The container makes a `NamedCache`
  (`resolve(NamedCache, [name, host])`); one made with `new` has no configuration.
- **A metric, label or `op`**: `docs/cache/02-metrics-and-traces.md`, and `cache-orm` and `cache-http`, which count
  under these names.
- **Transports, gaps and the retry of listening** are in `@spinajs/message-bus`: change them there.
