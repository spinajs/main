# @spinajs/email-verification-redis

For editing this package. Behaviour and key layout:
[docs/email-verification-redis/README.md](../../docs/email-verification-redis/README.md). Read "Store rules" in
[the guide of email-verification](../email-verification/CLAUDE.md#store-rules) first. A mistake here leaks checked
domains or the Redis password into logs, or loses a list.

## Test

From `packages/email-verification-redis`, one file or one test:
`npx mocha test/redis-store.test.ts --grep "<name>" --bail`. No Redis server is needed: that file runs on
`ioredis-mock`. The mock does not build ioredis errors, so test those in `ioredis-errors.test.ts` (real ioredis against
`FakeRedis` on loopback).

## Invariants

- **Every public method that talks to Redis runs its body in `run()`.** ioredis puts the arguments of a failed command
  on the error: domains, list URLs with a token, the `AUTH` password. Add a new method to `OPS` in
  `ioredis-errors.test.ts`.
- **Send transactions through `exec()`.** `tx.exec()` resolves even when a command in it failed.
- **The swap in `replaceSource()` runs `PERSIST`.** `RENAME` carries the TTL of the temporary set over, so without it
  the live list disappears after an hour.
- **The key names are a stored format**, listed in `docs/email-verification-redis/01-redis-store.md`; operators delete
  keys by name.

## Old patterns

They break the rules of `using-di` and `using-testing`. Do not copy them: the client that the store creates, watches
and closes itself (`session-provider-redis` and `cache-redis` each hold a version of the same code), and the patch of
`createClient` on the prototype in `test/support.ts`.
