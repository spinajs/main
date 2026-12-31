# @spinajs/authn-session

For editing this package. Behaviour and API: [docs/authn-session/README.md](../../docs/authn-session/README.md). Read
[01](../../docs/authn-session/01-issuing-and-restoring-sessions.md) before changing the issuer and
[05](../../docs/authn-session/05-writing-a-session-store.md) before changing the store contract. A mistake here brings
a logged out session back, lets a session through without its second factor, or signs everybody out.

## Test

From this directory, one file or one test:
`npx mocha --no-config --extension ts -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.
No live service is needed.

- In a file on `test/support.ts`, boot with `withSessionConfig(config, [DefaultSessionIssuer, SessionIssuer])` and end
  with `uncacheOwned([DefaultSessionIssuer, SessionIssuer])`: without the list a cached issuer keeps the last store.
- Move time with `FakeClock` of `@spinajs/authn-testing`; to land a write between a read and a write, copy
  `beforeNextWrite` from `issuer-hardening.test.ts`. For a write inside `touch`, use `TwoStepStore` of
  `touch-gating.test.ts`.
- `contracts.test.ts` loads the compiled `lib/` in its DI case, as the store packages do: rebuild first.

## Invariants

- **A raw id never reaches a store or a log.** `storageKeyOf` hashes it before every store call; log
  `facts.sessionHandle`. Pinned in `issuer.test.ts`: "stores only sha256(id)", "SR-18 a stored hash".
- **`storageKeyOf`, `sessionHandleOf` and `externalKeyOf` are stored or shown formats.** A changed one signs everybody
  out or breaks back-channel logout. `storage-key-vectors.test.ts` pins the first two only.
- **The order in `moveTo` is the revocation guarantee**: save the copy, check it for expiry, read the old row, delete
  it, and keep the copy only when this call's delete answered `true`. `issuer-hardening.test.ts` pins it.
- **An existing row is written only with `touch`, never with `save`**, which re-creates a row that a logout deleted.
- **`set` and `refresh` name the entry they write**: `touch(session, key)`. Without the name a store puts back all data
  the request read, over a value another request stored.
- **`refresh` changes `authn:lastSeenAt` on every write**, also when only the expiry moves. The changed entry ends
  parallel renewals; without it they lose ten rounds. `touch-gating.test.ts` pins one write for 30 parallel restores.
- **`read` in `renewStored` refuses what `write` refuses for any other reason than a change.** Else each round loses and
  ends in `SessionWriteConflict`. Only `refresh` catches that error; `set` must pass it on.
- **A persistent store reads its rows with `StoredSessionReader`.** A damaged row is an expired session with its owner:
  no error, which fails every request, and never `null`, which a revocation cannot find.
- **A pending session is never extended, and no write activates it** (SR-07): only `elevate` does, under a new id.
- **Only an absent `Expiration` of an active session means "never".** Anything unreadable, `Creation` included, has
  passed. Hand a store the epoch, not an invalid `DateTime`, which it may write as "none". Judge with `isExpired()`.
- **`SlidingCappedExpiration.initial()` is capped as `renew()` is**, because `elevate` keeps the old `Creation`.
  `renew()` has no side effects: the issuer calls it only to see whether the expiry would move.
- **Data keys under `authn:` belong to the issuer.** `set` refuses them, and `Subject`, `State`, `Impersonator` too.
- **`'*'` never goes into `ISession.Tenant`**, and there is no dependency on `@spinajs/tenancy`: the scope is read by
  name from the shared store. Pinned by `tenant-binding.test.ts` and `revoke-tenant.test.ts`.
- **In `sessionCookieOptions` the security flags come after the configured keys**, and an absent env means production.
- **A module that reads `authn.session` imports `./register-schema.js`**, or the key has no default when that module is
  loaded alone. `expiration.maxLifetime` is in the schema of `@spinajs/authn`.

## Where a change reaches further

- **`SessionProvider`, `ISession` or an export**: the db, redis and dynamodb stores, `etc/authn-session.api.md`, the
  lists in `contracts.test.ts`, docs pages 04 and 05. A new member is optional or concrete, as `deleteByTenant` is.
- **A rule for stores** needs a case in `src/testing/session-provider-conformance.ts`, which all stores run and which is
  public as `@spinajs/authn-session/testing`: import no test library but mocha and chai there. A case with a write
  between read and write uses its option `interleave`.
- **A rule for the issuer** needs one in `runSessionIssuerConformance` of `authn-testing`, whose `MemorySessionIssuer`
  must follow it.
- **The codec**: rows written by an older version must still decode.
- **A cookie builder**: `authn-http` (middleware, CSRF guard, socket source, `v3/responses.ts`) calls them.

## Old patterns

They break the rules of `using-di`, `using-configuration`, `shared-helpers` and `using-testing`. Do not copy or extend
them: the functions in `cookie.ts` that take settings and `env`, `peekingSessions` and its module-level store,
`ambientTenant` and `bindTenant`, the second names `appEnvOf`, `PUBLIC_DEFAULT_COOKIE_SECRET` and `SESSION_*_KEY`, the
service names in `config/session.ts`, the branch in `expiryMoves` for hand-built issuers, `test/support.ts`.
