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
- **`strip()` changes the error in place.** A cleaned copy would not reach the commands that wait with the same object,
  and it would lose the class and message that callers branch on.
- Read the comments in `close()` and in `errors.ts` before you change them.

## Where a change reaches further

- The tests of the three packages load this one from `lib/`: build it before you run them.
- `createClient(url, options)`, `clientOptions()` and `reportOutage(error, outage)` are overridden in those packages, in
  applications and in docs recipes. The commands of an application run inside `run()` and `transaction()`.
- `@spinajs/redis/testing` is published: a change of `FakeRedis`, `Rule` or a reply helper breaks tests of applications.
