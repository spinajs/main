# @spinajs/authn-orm

For editing this package. Usage, schema and the race of each store: [docs/authn-orm](../../docs/authn-orm/README.md).
A mistake here lets a login code, nonce or time step count twice, drops a login throttle, or makes stored MFA secrets
unreadable.

## Test

From `packages/authn-orm`, one file, one name:

```bash
npx mocha --no-config --extension ts -n loader=ts-node/esm --timeout 60000 test/mfa-store.test.ts --grep "sqlite" --bail
```

- Suites run per database through `bootDb(this, kind, …)` (`test/support/db.ts`): SQLite in memory, and a throwaway
  database on the Postgres at `127.0.0.1:15432` (`ORM_TEST_POSTGRES_PORT`). Without that server the Postgres half is
  **skipped, not failed**, in CI too. Set `N4_REQUIRE_PG=1` before you say Postgres passes.
- MySQL and SQL Server exist only as compiled SQL (`test/support/fake-orm.ts`, the `*-dialects` tests).
- `throttle-conformance.test.ts` makes 10,000 attempts; leave it out while iterating.

## Invariants

- **One conditional statement decides.** Single use, expiry and backoff are won by an insert that hits `UniqueViolation`
  or an `UPDATE … WHERE <old state>` and the affected row count. A read before it may only refuse early. Pinned by the
  "exactly one of 20 parallel" tests.
- **A lost throttle race may only throttle more.** `attempt` counts before the password check and undoes its claims in
  reverse when a later key refuses; a missed undo keeps the count.
- **Time comes from Node** (`ctx.now`, or `Date` at call time) through `checkedMs` and `instant`, never SQL `now()`.
  SQLite compares datetimes as text, which is why years outside 1000-9999 are refused.
- **A read that decides who somebody is compares the found row again in Node** (`find`, `get`, `redeem`). MySQL and SQL
  Server match `user:A` with `user:a`, also in `DISTINCT`. Keep these comparisons. Do not add `whereExactly`: ids are
  UUIDs or numbers.
- **Refuse, never cut.** `checkedText` and `identityKey` throw on a value longer than its column: a cut key would belong
  to someone else.
- **Stored forms are fixed**: recovery codes, `<type>:<id>`, the secret hashes and the throttle row key. Existing rows
  stop matching when one changes. Pinned by `recovery-codes`, `recovery-code-store` and, for the throttle row key,
  `throttle-config`.
- **A secret with a `value` of the caller is hashed with its identity and purpose** (`valueHash`): `secret_hash` is
  unique, and several identities may hold the same short code.
- **`/identity` and `/recovery-codes` import no store, model or migration.** Packages with memory stores load
  them, and importing the root registers a migration, tables and default services.
- **Register a store with `@Injectable(Contract)`.** `DbMfaStore` and `DbRecoveryCodeStore` are the only exceptions:
  they ask `hasImplementation` first. `DbMfaStore` needs it: released versions left that contract to the application, and
  the last registration wins, so the import would replace its store without a message. An application with its own secret
  and recovery code stores would then lose only the second one without the same question there. The import always filled
  the other contracts, so do not copy this into another store.
- **Ship no config value that names a service.** A config file loads for an app that has the package installed but never
  imports it. Core finds `DbAuthnThrottle` by itself (`boot-defaults.test.ts`).
- `AuthnThrottle` is both a model here and the contract in authn. Import the contract from `@spinajs/authn/contracts`.

## Where a change reaches further

- A column or table: a new migration, `TABLES` in `fake-orm.ts`, `migration.test.ts` and `docs/authn-orm/07-…`.
- `DbMfaStore` is the `MfaSecretStore` of `TotpMfaStep` (authn-totp), `DbRecoveryCodeStore` the `RecoveryCodeStore` of
  `WebAuthnMfaStep` (authn-webauthn), each unless the application registered its own (`mfa-store-registration.test.ts`).
  Both write one set of recovery codes per identity, so their code format must stay the same.
- `identityKey`: authn-totp and authn-webauthn import it. `readInstant` and `parseIdentityKey`: authn-webauthn.
- Throttle and nonce behaviour: the conformance suites in `authn-testing` run against the memory stores as well.
- A new subpath: `exports` and `typesVersions` in `package.json`.

## Old patterns

They break the rules of `using-di`, `using-orm` and `shared-helpers`. Do not copy or extend them: `processKey`,
`hashKeyOf`, `init()` and `load()` in `db-throttle.ts`; the constructor argument and `store()` of `DbMfaEnrolments` and
`DbMfaEnrolmentMarks`; `columnValues` (use `@DT({ nullable: true })`); new re-exports of names from `authn` (the ones in
`nonces/nonce-store.ts` and `throttle/index.ts` are documented and stay).
