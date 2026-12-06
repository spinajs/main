# Cache and de-duplicate slow async lookups

A profile service takes 50 ms per call, a feature-flag document changes every few minutes, and a burst of requests asks for the same thing at the same moment. Cache per key with a size limit and a TTL, let concurrent callers share one load, drop related entries by tag, and keep serving the last good value when a reload fails.

## When to use

- Many requests read the same remote data: profiles, prices, permissions, signing keys.
- A cold cache under load sends the same request to the backend dozens of times at once (a cache stampede).
- One document (flags, discovery metadata, a key set) should be reloaded periodically, and an outage of its source must not break your app.
- Entries must be dropped together when something changes: everything of one tenant, one user.

## What you need

- Packages: `@spinajs/util`

## Steps

1. Hold the values in an `LruTtlCache` with `maxEntries` and a default `ttlMs`.
2. On a miss, load through `singleFlight`, so concurrent misses for one key share one call.
3. Tag each entry when you store it, and call `invalidate(tags)` when the source tells you something changed.
4. For a single value reloaded by age, use `RefreshingCache` with `maxAgeMs` and `retryAfterFailureMs`.

```ts sample
import { LruTtlCache, RefreshingCache, singleFlight, sleep } from '@spinajs/util';

type Profile = { id: string; name: string; tenant: string };

let backendCalls = 0;
async function fetchProfile(id: string): Promise<Profile> {
  backendCalls++;
  await sleep(50);
  return { id, name: `User ${id}`, tenant: 'acme' };
}

const profiles = new LruTtlCache<string, Profile>({
  maxEntries: 10_000,
  ttlMs: 60_000,
  onEvict: (id, _profile, reason) => console.log(`profile ${id} left the cache: ${reason}`),
});
const loading = new Map<string, Promise<Profile>>();

async function getProfile(id: string): Promise<Profile> {
  const cached = profiles.get(id);
  if (cached) return cached;
  return singleFlight(loading, id, async () => {
    const profile = await fetchProfile(id);
    profiles.set(id, profile, { tags: [`tenant:${profile.tenant}`] });
    return profile;
  });
}

const flags = new RefreshingCache<Record<string, boolean>>({
  load: async () => ({ newCheckout: true }),
  maxAgeMs: 30_000,
  retryAfterFailureMs: 5_000,
  onRefresh: (value) => console.log('flags reloaded', value),
});

(async () => {
  const [a, b, c] = await Promise.all([getProfile('42'), getProfile('42'), getProfile('42')]);
  console.log(a === b && b === c, backendCalls); // true 1

  await getProfile('42');
  console.log(backendCalls); // 1, served from the cache

  profiles.invalidate(['tenant:acme']); // profile 42 left the cache: invalidated
  await getProfile('42');
  console.log(backendCalls); // 2

  if ((await flags.get()).newCheckout) console.log('new checkout enabled');
})().catch(console.error);
```

## How it works

- `LruTtlCache.get` returns a live value and marks it most recently used; an expired entry is dropped on read. A `set` beyond `maxEntries` evicts the least recently used entry. `onEvict` reports each entry that leaves, with the reason: `expired`, `capacity`, `replaced`, `invalidated`, `deleted` or `cleared`.
- `singleFlight(map, key, load)` stores the promise of a load in `map` while it runs, so callers that arrive meanwhile get the same promise. Once it settles, success or failure, the key is removed: the next miss loads again, and a failure is not cached.
- `RefreshingCache.get()` serves the value while it is younger than `maxAgeMs`, otherwise reloads. Concurrent callers share one reload. When a reload fails and a value exists, the last good value is served, and no new load starts for `retryAfterFailureMs`. When no value was ever loaded, the error reaches the caller.
- Neither class depends on Node or on DI; build one per process and share it, for example as a DI value.

See [Async helpers, caches and graphs](../14-async-helpers-caches-and-graphs.md) for every option.

## Variations

- **Cache the promise itself.** `memoizeAsync(map, key, load)` keeps a fulfilled promise in `map` and removes a rejected one. With an `LruTtlCache<K, Promise<V>>` as the map it is a cache with de-duplication in one call, without tags:

  ```ts
  const keys = new LruTtlCache<string, Promise<CryptoKey>>({ maxEntries: 100, ttlMs: 3_600_000 });
  const key = await memoizeAsync(keys, kid, () => importKey(kid));
  ```

- **Run setup once.** `onceAsync(fn)` shares one call of `fn` among all callers, for a lazy connection or a schema download; a rejection is not kept, so the next call tries again.
- **Bound memory by size.** Pass `maxWeight` and a `weight` per `set` (for example the byte length of a cached body); the least recently used entries leave until the total fits.
- **Bound a plain map.** `BoundedMap(max)` drops the oldest key when full, for maps keyed by request data that need no TTL.
- **Test expiry without waiting.** Pass a `ManualClock` as `clock` and move it with `advance(ms)`:

  ```ts sample
  import { ManualClock, RefreshingCache } from '@spinajs/util';

  const clock = new ManualClock();
  let sourceUp = true;
  const flags = new RefreshingCache({
    clock,
    maxAgeMs: 30_000,
    retryAfterFailureMs: 5_000,
    load: async () => {
      if (!sourceUp) throw new Error('flag service down');
      return { newCheckout: true };
    },
  });

  (async () => {
    await flags.get();
    sourceUp = false;
    clock.advance(40_000);
    console.log(await flags.get(), flags.fetchedAt); // { newCheckout: true } 0: the last good value
  })().catch(console.error);
  ```

## Pitfalls

- **A plain `Map` as a cache** grows with every key a client sends. Use `LruTtlCache` or `BoundedMap` for anything keyed by request data.
- **Caching failures.** Store a value only after the load succeeded, as above; `singleFlight` and `memoizeAsync` never keep a rejected promise.
- **`size` counts expired entries** that were not read since. Do not use it as a count of live entries.
- **A `ttlMs` that is not a finite number above 0** stores nothing, silently. Check the value when it comes from configuration.
- **Per-instance caches go stale differently** on each instance. Invalidate on every instance (for example from a queue message), or keep TTLs short.

## See also

- [Async helpers, caches and graphs](../14-async-helpers-caches-and-graphs.md)
- [Call an unreliable service](02-call-an-unreliable-service.md)
- [Process many items without overloading a dependency](03-bounded-concurrency.md)
