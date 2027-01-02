# @spinajs/throttle

For editing this package. Behaviour and API: [docs/throttle/README.md](../../docs/throttle/README.md). A mistake here lets
somebody guess passwords faster, or refuses everybody.

## Test

From `packages/throttle`, one file or one test; none needs a live service (SQLite in memory, PostgreSQL as
PGlite):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

## Invariants

- **A store may err only towards more throttling.** Of N parallel attempts on a fresh key exactly `free` pass, and of
  N parallel `increment` calls no more than the limit read a count within it. `store-contract.test.ts` runs every store.
- **A store hashes every id and window key before it keeps it.** Callers pass logins, addresses and session ids as they
  are. An id never appears in a log line either.
- **`DbThrottleStore` decides in one conditional statement, without a transaction** (the SQLite driver shares one handle),
  and compares against the `nowMs` it was given, never SQL `now()` or a datetime read back. Its selects call `onPrimary()`: a late
  replica answers a lower count. A missed undo keeps the count.
- **The row key is fixed**: HMAC-SHA256 under `throttle.secret`, base64url. Running waits are lost when it changes.
- **The root entry loads no ORM.** Only `/db` may import `@spinajs/orm`, an optional peer.
- **No method of `MemoryThrottleStore` awaits.** That alone makes its calls atomic.
- **A full flow table refuses, a full window table forgets the oldest window.** A refusal there would answer 429 to every
  new client until a window ends.
- **`KeyedBackoff` creates gates before counted keys**, so a counted key has the later `run`; `MemoryThrottleStore.succeed`
  subtracts only those. Test: "takes nothing off a target for a by row whose run began before it".
- **`THROTTLE_STORE` never falls back to memory when several other stores are registered.** Each process would count apart
  without a word.

## Where a change reaches further

- **`ThrottleStore`** has subclasses in applications, which follow `docs/throttle/03-throttle-stores.md`. `DbThrottleStore`
  has the subclass `AuthnThrottleRows` in `authn-orm`, which also imports `/db`: with it loaded, `@RateLimit` counts there.
- **`Throttle` and `KeyedBackoff`**: `authn` (`MemoryAuthnThrottle`, `StoreAuthnThrottle`) and its conformance kit in
  `authn-testing`. Run `test/throttle/*.test.ts` of `authn` and `throttle-conformance.test.ts` of `authn-orm`.
- **`increment` and `THROTTLE_STORE`**: `ThrottleMiddleware` and `RateLimitMiddleware` of `http`.
- **`backoffDelayMs` stays in `@spinajs/util`**: `queue-amqp-transport` uses it too, and `authn/contracts` may not import
  this package.
