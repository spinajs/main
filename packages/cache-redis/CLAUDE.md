# @spinajs/cache-redis

For editing this package. Behaviour and API: [docs/cache-redis/README.md](../../docs/cache-redis/README.md); the
contracts it implements are `CacheStore` and `TagBus` in `packages/cache/src`, `MessageTransport` in
`packages/message-bus/src`. A mistake here serves an invalidated value to every process that shares the Redis, for up to
`cache.maxTtl`.

## Test

From `packages/cache-redis`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/store.test.ts --grep "<name>" --bail`.

- Boot with `mockApp()` from `test/support.ts`: `ioredis-mock` shares one keyspace per host and port, and `mockApp`
  takes a new host each time.
- The mock accepts a `PX` that is not a positive integer and never refuses a command. It has no `status`, so `dispose()`
  never takes the `QUIT` path on it. For a refused command or a log line use `FakeRedis`, as `test/log.test.ts` does.
- A second store of the same app is `openStore(app)`: it stands in for another process on the same Redis.
- `test/redis-server.test.ts` runs only when `CACHE_REDIS_URL` is set. It calls `SCRIPT FLUSH`, which is server-wide:
  use a Redis of its own. `.github/workflows/cache-redis.yml` runs it on every change of this package.

## Invariants

- **`keyPrefix` never reaches ioredis.** `READ_ENTRY` builds the version keys itself, and ioredis prefixes only `KEYS`.
- **`entry.ts`, `keys.ts` and `READ_ENTRY` are one format.** The script splits the first two lines on `,` and appends a
  tag as stored to the version prefix, so a tag has the same URI encoding in both.
- **A version is never handed out twice, and a missing one matches nothing.** No counter, no default such as `'0'`: an
  evicted key would start again at a version an old entry still holds.
- **Every store call goes through `Connection.standalone()`, and `PUBLISH` through `Connection.run()`.** On a Cluster
  node, reads would work while bumps fail. An error of a command sent on `client` directly holds its arguments (keys,
  the password of `AUTH`), and `@spinajs/cache` logs it.
- **Redis errors leave the store.** `@spinajs/cache` counts them and keeps a refused bump; a caught one is a lost
  invalidation.
- **`RedisMessageTransport` reports a gap only after Redis confirmed a later `SUBSCRIBE`.** An earlier gap would lose what is
  sent in between; the first one comes from the bus.
- **Its channel is not the one of `RedisTagBus`.** Both run at the same time, and neither reads the format of the other.
- **No `preferTagBus` call.** `RedisTagBus` is the bus only where `cache.bus` names it.

## Where a change reaches further

- Connecting, closing and the cleaning of errors are in `@spinajs/redis`: change them there. The level and the text of
  the outage line are here, in `reportOutage()`.
- **Old and new processes share entries and bump messages during a deployment.** Each deletes entries it cannot read,
  so a new entry format takes a new key letter instead of `e:`. An old process ignores a bump it cannot read, and its
  memory caches stay stale.
- `RedisCacheStore` and `RedisTagBus` are configuration values (`store`, `lower`, `cache.bus`): a rename breaks
  applications.
- `createClient(url, options)` is overridden in the test recipe of `docs/cache-redis/recipes/01-*.md`.

## Old pattern

It breaks the rules of `using-di`. Do not copy or extend it: the connection that `bus.ts` looks up by hand.
