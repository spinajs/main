# @spinajs/authn-token

For editing this package. Behaviour: [docs/authn-token/README.md](../../docs/authn-token/README.md).

A mistake here keeps a revoked token alive, widens what a token may do, or writes a secret to a log.

## Test

From this directory, no server needed (in-memory sqlite):
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/v3/<file>.test.ts --grep "<name>" --bail`

- `bootV3Db()` (`test/v3/db.ts`) gives the migrated database, `tokenServiceOver()` (`test/v3/services.ts`) a service
  built by DI over doubles. Register a new double in that child container.
- A `new` configuration for a test lists the cache `authn-token` under `cache.caches`; `V3DbConfiguration` gets it from
  the compiled `lib/config`. Set `cache.ttlJitter` to `0` to measure a lifetime.
- A test that bans or changes an owner publishes `identityTag(owner)` on the `MessageBus`; else `validate()` answers from
  cache.

## Invariants

- **A match on the previous hash counts only until `PreviousValidUntil`**, in `validate()` and in `revokeByPlaintext()`.
  Both compare the stored hash again after the query, because a database may ignore case.
- **Every revocation, rotation and update goes through `changed()`**: `Caches.apply()`, again after the commit together with
  `Caches.invalidate()`, which publishes. The publish does not wait for `apply()`, which waits for the stores of all
  caches ("is refused on both sides while the store of another cache hangs").
  A validation inside the caller's transaction caches the old row again ("is refused on both sides after the commit").
  The own evictions stay although the bus delivers the tag here too: it waits for its members first, and rejects once
  it is disposed ("refuses the token here ...").
- **`lookup()` comes before the rows are read** in `TokenValidator`, and `fill()` gets the tags of the row, or a
  revocation that overtakes the read is lost ("keeps no result of a validation that a revoke overtook").
- **Accepted tokens stay in the memory of the process**: `TokenValidator` refuses another store than `MemoryCacheStore`.
  Who can write to a shared store could add a token that was never issued. The key is the hash of a secret, never the
  secret.
- **The affected row count of a write decides its answer.** A rotation and a revocation repeat their condition in the
  `WHERE`, and a rotation also names the old hash, so of two at once one caller gets a secret that works ("of two
  rotations racing for one token").
- **What a hook returns is checked like input.** Hooks work on copies, may only narrow, and get no plaintext
  (`test/hooks.test.ts`). `now` and the owner are never read from them.
- **A stored row is not trusted.** An unknown key in `Scope`, an unknown `Kind` or `Tenant`, an empty `ExpiresAt`, or
  roles on an agent token refuse the token. A new scope key goes into `SCOPE_KEYS` (`src/scope.ts`) too, or its tokens
  are refused.
- **A role name holds no comma**: `Roles` is one comma-joined column, and a comma would add a second role.
- **`list`, `rotate`, `update` and `revoke` filter by the tenant scope of the call**; `revokeAllFor`, `revokeById` and
  `revokeByPlaintext` never do, so a password reset ends the tokens of every tenant.
- **A strategy reads `credentials.token` once per method, in `tokenOf()`**, so a getter cannot swap it after the check.
- **Throttle keys come from a hash of the whole credential**, never from a claim: anyone can write another subject
  into a JWT and would slow down that subject.
- **A JWT never sets `emailVerified`**: it would link to an account by its email address.
- **`staleForMs` of a remote issuer stays 0**: a key set is used for ten minutes at most, also while the host is down
  ("refuses a known key once the cached set is older than ten minutes").
- **The `Orm` property of the service and the owner resolver looks unused**: injecting it binds `AccessToken`.
- **`config/authn-token.ts` names no migrations directory**: an entry there replaces the application's own directories.
- **`authn:token-create` shows only class and code of an error that is not ours, and throws without it as the cause**: a
  driver error can hold the hash, and the CLI logs the whole error it gets.

## Where a change reaches further

- **`TokenService` is declared in `authn/src/contracts/token.ts`.** `authn-testing` has a fake, a conformance suite and
  the behaviour cases A14, A15 and A38 for it; `authn-http` has its routes.
- **`users-http` finds `TokenProfilePolicy` by its name.** A rename compiles and breaks it.
- **`authn.method` `'token'` is read by `authz-rbac`** to cut roles; a strategy that answers another method is not cut.
- **`authn-http` reads `authn.token.prefix` and `headerName`** to pick the header, before any strategy runs.
- **The tenant scope is read by name in five places**: `service/tenant.ts`, `authn-session/src/issuer.ts`,
  `authz/src/host/decision-log-tap.ts`, `audit/src/context.ts`, `tenancy/src/scope.ts`. Change all five.

## Old patterns

They break the rules of `using-di`, `using-log`, `using-orm` and `shared-helpers`. Do not copy or extend them:
`ambientTenant` in `tenant.ts`.

`affected()` in `token-service.ts` stays: it throws when the driver reports no number. `rowsAffected` answers 0 there,
and a revocation that worked would read as "not found" and leave the token in the cache.
