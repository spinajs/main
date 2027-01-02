# @spinajs/authn-keys

For editing this package. Behaviour: [docs/authn-keys/README.md](../../docs/authn-keys/README.md).
A mistake here accepts a forged or revoked key, or changes signed bytes that clients outside this repository produce.

## Test

- The command of the root `CLAUDE.md` works as it is. No server is needed: the database is in-memory sqlite.
- `keysApp(authn, fakes)` (`test/support/keys-app.ts`) resolves the registry in a child container with the given
  `authn` configuration and the cache `authn-keys`; `keysParts()` (`test/harness.ts`) adds the strategies and a fake core, and
  `keysWorld()` a service that registers keys and signs its requests with them. End the describe with
  `afterEach(disposeTestApps)`. `bootSqlite()` (`test/db.ts`) starts an app in the root container over a new database:
  call it in each test, before `keysApp()`.
- `late-schema`, `cli-orm-boot` and `signer-entry` start processes over the built `lib/`: build this package first.

## Invariants

- **Claim a nonce or redeem a challenge only after the signature holds**, or anyone can use up another client's
  ("a bad signature burns nothing; a good one redeems once").
- **A path that finds no usable key does the work of a signature check too (`unknownKeyWork`)**, or the answer time
  tells which keys exist ("does the signature work for unknown, revoked and expired keys").
- **The algorithm comes from the key.** `KeySignatures` checks the key again on use, because a verifier's caller hands
  in its own keys ("a weak key handed in by the lookup is unknown_key, never verified").
- **`isSmallOrder` on an Ed25519 signature looks redundant**: some OpenSSL versions accept such a forgery.
- **`register` checks key, proof, hooks, duplicate, in that order**, and builds the record before the hooks run. A
  hook must not change what is stored, and only a holder of the key may learn that it exists.
- **An instant the database cannot give back becomes an invalid `Date`, never a missing one**: a missing `revoked_at`
  makes a revoked key valid. A `scope` it cannot read ends the key too: without a scope a key has no limits. A new
  nullable datetime or JSON column needs its own flag in `withValueFlags` (`orm-store.ts`).
- **`OrmKeyStore.get` compares the `kid` again after the query**, because MySQL ignores case by default.
- **Announce a change through `Store.afterCommit`.** Published inside a caller's transaction, other caches read the old
  row again (`key-revoke-after-commit.test.ts`). A store with transactions must override `afterCommit`.
- **The registry drops a revoked key itself (`Caches.apply`)**, before the bus is asked: that waits for its members
  first, and rejects once it is disposed. The publish does not wait for `apply()`, which waits for the stores of all
  caches ("a revoke holds on both while the store of another cache hangs").
- **`lookup()` comes before `Store.get` in `byId`**, and `fill()` gets the tag of the owner, or a revoke that overtakes
  the read is lost ("a read that the tag of the key overtook stores nothing"). Unknown kids stay out of the cache
  ("finds a key registered right after a lookup missed it").
- **Keys stay in the memory of the process**: the registry refuses another store than `MemoryCacheStore` when it
  resolves. Who can write to a shared store could add a key that verifies.
- **The order of the checks in `StrictJwsVerifier` is its error code**, and `parseStrictJson` refuses what the Rust
  verifier of the canvas project refuses. `c8.test.ts` pins both with its tickets, and the signer byte for byte.
- **`Signature-Input` goes into the signature base as sent**, so its parser must keep accepting one spelling only.
- **An error about a signing key names its position or `kid`, never the text**: that text is the private key.
- **The `Orm` property of `OrmKeyStore` looks unused**: without it the commands run with unbound models.
- **`config/authn-keys.ts` names no migrations directory**: an entry there replaces the application's own directories.
- **What `src/signer.ts` reaches loads no ORM and no configuration**: clients that only sign use that entry point.
  Test: `signer-entry.test.ts`.
- **A module that reads `authn.keys` imports `register-schema.js`**, or a command gets no defaults.

## Where a change reaches further

- **Signed and stored formats, which clients or rows already hold:** `challengeSigningInput`, `assertionIssuer`,
  `signatureBase`, `thumbprint`, the JSON of `jwk` and `scope`, and `principalKey` in `created_by`. After a change to the key of `claimOnce`, a
  request that was accepted before the deploy is accepted once more. `key-challenge:<rid>` must fit 32 characters in
  `authn_secret`.
- **`KeyRegistry`, `KeyStore` and the JWS types are declared in `authn/src/contracts`.** `authn-testing` has
  `MemoryKeyStore` and the behaviour cases A17, A18 and A38.
- **`authn-http` repeats rules of this package:** the audience fallback (`keys/gate.ts`), and the `typ` that marks an
  assertion (`extractors/bearer.ts`). For that reader `assertion.typ` is in the schema of `authn`, not in this one.
- **A new per-request credential kind goes into both `KEY_KINDS`**: `authn/src/service/default-authn-service.ts`, or its
  audit events are called `token.use`, and `authn-http/src/resolvers/credential.ts`, or no request is signed in with it.
