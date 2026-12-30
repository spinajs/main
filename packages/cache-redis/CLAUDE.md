# @spinajs/cache-redis

For editing this package. Behaviour and API: [docs/cache-redis/README.md](../../docs/cache-redis/README.md); the
contracts it implements, `CacheStore` and `TagBus`, are in `packages/cache/src`. A mistake here serves an invalidated
value to every process that shares the Redis, for up to `cache.maxTtl`.

## Test

From `packages/cache-redis`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/store.test.ts --grep "<name>" --bail`.

- Boot with `mockApp()` from `test/support.ts`: `ioredis-mock` shares one keyspace per host and port, and `mockApp`
  takes a new port each time.
- The mock accepts a `PX` that is not a positive integer and never refuses a command. It has no `status`, so `dispose()`
  never takes the `QUIT` path on it.
- `test/redis-server.test.ts` runs only when `CACHE_REDIS_URL` is set. It calls `SCRIPT FLUSH`, which is server-wide:
  use a Redis of its own. `.github/workflows/cache-redis.yml` runs it on every change of this package.

## Invariants

- **`keyPrefix` never reaches ioredis.** `READ_ENTRY` builds the version keys itself, and ioredis prefixes only `KEYS`.
- **`entry.ts`, `keys.ts` and `READ_ENTRY` are one format.** The script splits the first two lines on `,` and appends a
  tag as stored to the version prefix, so a tag has the same URI encoding in both.
- **A version is never handed out twice, and a missing one matches nothing.** No counter, no default such as `'0'`: an
  evicted key would start again at a version an old entry still holds.
- **Every store call takes its client from `standalone()`.** On a Cluster node, reads would work while bumps fail.
- **Redis errors leave the store.** `@spinajs/cache` counts them and keeps a refused bump; a caught one is a lost
  invalidation.
- **No `preferTagBus` call.** `RedisTagBus` is the bus only where `cache.bus` names it.

## Where a change reaches further

- **Old and new processes share entries and bump messages during a deployment.** Each deletes entries it cannot read,
  so a new entry format takes a new key letter instead of `e:`. An old process ignores a bump it cannot read, and its
  memory caches stay stale.
- `RedisCacheStore` and `RedisTagBus` are configuration values (`store`, `lower`, `cache.bus`): a rename breaks
  applications.
- `createClient(url, options)` is overridden in the test recipe of `docs/cache-redis/recipes/01-*.md`.

## Old patterns

They break the rules of `using-log` and `using-di`. Do not copy or extend them: `warnCache()` in `log.ts`
and the connection that `bus.ts` looks up by hand.
