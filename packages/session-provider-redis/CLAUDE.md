# @spinajs/session-provider-redis

For editing this package. Behaviour and API:
[docs/session-provider-redis/README.md](../../docs/session-provider-redis/README.md). A mistake here leaves a session
alive after a logout or a ban, or signs everybody out.

## Test

From `packages/session-provider-redis`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- `bootStore()` in `test/support.ts` starts an app with a `RedisSessionConnection` over `ioredis-mock`. All mock clients
  share one keyspace: call `truncate()` first. `recorded()` gives the lines the store and the reader log.
- For what real `ioredis` throws, point a `RedisSessionConnection` at `FakeRedis` of `@spinajs/redis/testing`, as
  `test/ioredis-errors.test.ts` does.
- `test/redis-server.test.ts` needs a real Redis and **skips** without `SESSION_REDIS_URL`; no other file needs one. It
  keeps to a key prefix of its own. The `redis` service of the root `docker-compose.yml` (profile `test`) serves
  `redis://127.0.0.1:16379/14`; `.github/workflows/session-provider-redis.yml` runs the suite on every change here and in
  `authn-session`.

## Invariants

- **`touch` writes only through `TOUCH_SCRIPT`**, renewing the exact text it read, never the caller's session. A plain
  `SET` brings back a session that a logout deleted after the read.
- **A row and its index sets change in one `MULTI`, and `indexSetsOf()` is the only list of those sets.** A row missing
  from a set survives its revocation. A new index also goes into `keyPatterns()` and into
  `StoredSessionReader` of `authn-session`.
- **Index sets get no TTL.** `touch` renews the row only: a set would expire before its sessions and a ban miss them.
- **A field that is present but unreadable ends the session.** Otherwise a revocation cannot find it. The rule, and which
  values mean "none", are in `StoredSessionReader`; `toSession()` only parses.
- **A read deletes no session of its owner and unlinks only ids whose key is gone.** An old process in a rolling update
  cannot read every row. Deleting it signs the user out for good; unlinking it hides a live session from a ban.
- **A script gets every key through `KEYS`.** `ioredis` puts `keyPrefix` on those only.
- **A public method that calls Redis runs its body in `run()`** and gets a row in `CELLS` of
  `test/ioredis-errors.test.ts`: `ioredis` errors carry session keys, stored values and the password.
- **Log lines and errors name the subject, never the session id**, the storage key of a bearer credential.

## Where a change reaches further

- **Key names and JSON fields** are a stored format ("Schema" in
  `docs/session-provider-redis/01-redis-session-store.md`). Rows that running installations hold must stay readable, or
  every user is signed out.
- **A rule of `SessionProvider`** also holds for `MemorySessionStore`, `session-provider-db` and
  `session-provider-dynamodb`; its test goes into `packages/authn-session/test/conformance`.
- **Connecting, closing, the log line of an outage and the cleaning of errors** are in `packages/redis`.
