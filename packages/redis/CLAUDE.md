# @spinajs/redis

For editing this package. Behaviour and API: [docs/redis/README.md](../../docs/redis/README.md). `cache-redis`,
`session-provider-redis` and `email-verification-redis` connect through it. A mistake here puts passwords, keys or
stored values into their logs, or keeps an application from ending.

## Test

From `packages/redis`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/connection.test.ts --grep "<name>" --bail`.

- No Redis server is needed: `sampleApp()` of `test/support.ts` boots a connection, and `FakeRedis` answers it. Real
  `ioredis` builds the errors, so do not use `ioredis-mock` here.
- Look for a secret in `printed(error)` or in `lines`, not in `error.message`: `ioredis` keeps it in other fields too.

## Invariants

- **The base class sets no `ioredis` option.** A time or retry limit that suits a cache would sign people out of a
  session store. A limit belongs in the schema of the package that connects.
- **`watch()` cleans the error on every attempt, before it decides whether to log.** `ioredis` rejects the waiting
  commands with that same object, so the attempts that write no line carry the password too.
- **Every client goes through `watch()`.** It logs the outage and puts the client on the list that `dispose()` closes.
- **`close()` sends `QUIT` only on a client that is `ready`.** On any other, `QUIT` waits until Redis is back.
- **`close()` calls `connect()` before `disconnect()` while the client is `reconnecting`.** Between two attempts
  `disconnect()` only stops the timer, and waiting and later commands would never settle.
- **`close()` does not call `disconnect()` on a client that has ended.** It starts a timer that keeps the process alive
  for two seconds.
- **`redact()` stays linear.** Without `(?<!\S)` in its last pattern a long word full of `:` takes minutes.
- **`strip()` changes the error in place and never throws.** Class and message must survive for the caller, and a frozen
  error is passed on as it is. In `stack` it replaces the message only, or paths such as `node_modules/@spinajs`
  would be redacted too.

## Where a change reaches further

- The tests of the three packages load this one from `lib/`: build it before you run them.
- `createClient(url, options)` and `clientOptions()` are overridden in those packages, in applications and in docs
  recipes. The commands of an application run inside `run()` and `transaction()`.
- `Redis connection error` is the log line that `docs/cache-redis` tells operators to look for.
- `@spinajs/redis/testing` is published: a change of `FakeRedis`, `Rule` or a reply helper breaks tests of applications.
