# @spinajs/authn-keys

For editing this package. Behaviour: [docs/authn-keys/README.md](../../docs/authn-keys/README.md).
A mistake here accepts a forged or revoked key, or changes signed bytes that clients outside this repository produce.

## Test

- The command of the root `CLAUDE.md` works as it is. No server is needed: the database is in-memory sqlite.
- `keysApp(authn, fakes)` (`test/support/keys-app.ts`) resolves the registry in a child container with the given
  `authn` configuration; `keysParts()` (`test/harness.ts`) adds the strategies and a fake core. End the describe with
  `afterEach(disposeTestApps)`. `bootSqlite()` (`test/db.ts`) registers its configuration in the root container once per
  run: call it before the app is created, and `clearKeys()` before each test.
- Strategies built with `new` and a deps object skip injection and configuration: add a test that resolves from DI too.
- `late-schema`, `cli-orm-boot` and `signer-entry` start processes over the built `lib/`: build this package first.

## Invariants

- **Claim a nonce or redeem a challenge only after the signature holds**, or anyone can use up another client's
  ("a bad signature burns nothing; a good one redeems once").
- **A path that finds no usable key does the work of a signature check too (`unknownKeyWork`)**, or the answer time
  tells which keys exist ("does the signature work for unknown, revoked and expired keys").
- **The algorithm comes from the key.** `publicKeyObject` checks the key again on use, because a verifier's caller hands
  in its own keys ("a weak key handed in by the lookup is unknown_key, never verified").
- **`isSmallOrder` on an Ed25519 signature looks redundant**: some OpenSSL versions accept such a forgery.
- **`register` checks key, proof, hooks, duplicate, in that order**, and builds the record before the hooks run. A
  hook must not change what is stored, and only a holder of the key may learn that it exists.
- **An instant the database cannot give back becomes an invalid `Date`, never a missing one**: a missing `revoked_at`
  makes a revoked key valid. A new nullable datetime needs its own flag in `withInstantsSet` (`orm-store.ts`).
- **`OrmKeyStore.get` compares the `kid` again after the query**, because MySQL ignores case by default.
- **Announce a change through `store.afterCommit`.** Published inside a caller's transaction, other caches read the old
  row again (`key-revoke-after-commit.test.ts`). A store with transactions must override `afterCommit`.
- **`CachedKeyStore` evicts a revoked key itself**, before the bus is asked: that waits for its members first, and
  rejects once it is disposed.
- **Every eviction in `CachedKeyStore` also raises `epoch`**, or a read that began before a revoke stores the old key.
  Unknown kids stay out of the cache ("finds a key registered right after a lookup missed it").
- **The key cache is an `LruTtlCache`, not `cache()`.** The store of a named cache is set by configuration and may be
  shared; who can write there could add a key that verifies.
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
  `signatureBase`, `thumbprint`, `encodePrincipalRef`, `encodeCeiling`. After a change to `nonceKey`, a request that was
  accepted before the deploy is accepted once more. `key-challenge:<rid>` must fit 32 characters in `authn_secret`.
- **`KeyRegistry` and the JWS types are declared in `authn/src/contracts`.** `authn-testing` copies the shape of
  `KeyStore` as `KeyStorePort` and holds the behaviour cases A17, A18 and A38.
- **`authn-http` repeats rules of this package:** the audience fallback (`keys/gate.ts`), and the `typ` that marks an
  assertion (`extractors/bearer.ts`). For that reader `assertion.typ` is in the schema of `authn`, not in this one.
- **`proofHolds` in `registry.ts` and `KeyChallengeStrategy.verify` check the answer to a challenge.** Change both.
- **A new per-request credential kind goes into both `KEY_KINDS`**: `authn/src/service/default-authn-service.ts`, or its
  audit events are called `token.use`, and `authn-http/src/resolvers/credential.ts`, or no request is signed in with it.

## Old patterns

They break the rules of `using-di`, `using-configuration` and `shared-helpers`. Do not copy or extend them:
`keysOptionsOf`, the `...Deps` objects of the strategies and their getters, `usableKey`, `registerJwsSigner`,
`encodePrincipalRef`, `decodePrincipalRef`, the `stamped` map in `registry.ts`, `createHash('sha256')` by hand.
