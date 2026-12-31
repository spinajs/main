# @spinajs/authn-local

For editing this package. Behaviour: [docs/authn-local/README.md](../../docs/authn-local/README.md), one page per
topic. A mistake here locks users out, keeps a stolen password alive, or tells strangers who has an account.

## Test

From `packages/authn-local`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

- `test/kit.test.ts` takes about 5 minutes: pass `--grep` with a requirement id (`"A11"`), or run it in the
  background. Its cases live in `@spinajs/authn-testing` and are read from its `lib/`.
- `test/config-schema.test.ts` starts processes that load `lib/config/authn-local.js`: build this package first.
- A test that resolves from the root container uncaches the abstract key, the class and `AuthnAudit`, which keeps the
  listeners it was built with.

## Invariants

- **Every failing login and every check of an old password costs exactly one argon2 verify**, on the dummy hash when
  there is nothing to compare: an early return shows which accounts exist (`strategy.test.ts`, `service.test.ts`).
- **Every path through a redeem makes the same number of `SecretStore.redeem` calls**, on `throwaway()` identities
  where no real one is due: reset 2, verification 2, email code 6 (`reset`, `email-change`, `email-code-step` tests).
- **A write that follows a verify passes the verified hash as `expected` and never retries** (login rehash, `change`).
  Otherwise it undoes an expiry or a reset that landed meanwhile. `set`, a reset and an expiry always overwrite.
- **A secret is issued only in `deliver()`**, and the address is read again after it. No `AuthnMailRequest`, job, event,
  log line or hook holds a secret, code or stored address, except `PasswordResetOutput.address`.
- **Log the error name, never the error**: a store error can carry the hash in its message.
- **`requestReset` and `requestCode` count the throttle, answer, and look the login up in deferred work.** A lookup
  before the answer shows by its time which logins exist (`reset.test.ts` SR-04).
- **`assertRevocable()` runs before a password is stored and before a reset secret is redeemed.** A process that cannot
  end the sessions and tokens must change nothing (`revocation-services.test.ts`). Skipped for `set` with `newIdentity`
  and for an aged expiry, which ends the sessions first.
- **An aged expiry ends the sessions before it writes the marker; an admin expiry the other way round.** The job skips
  marked identities, so a failed revoke must leave the identity unmarked (`expiry.test.ts`).
- **The login accepts 8 to 128 characters, whatever `policy.minLength` says**, or raising the setting locks people
  out. Passwords are never trimmed.
- **`EmailCodes.issue` stores the attempt tickets before the code, and `verify` spends a ticket first.** The tickets
  are the attempt limit across processes; there is no counter.
- **`reset.revokeTokens` is `enum: [true, false]` in the schema, not `boolean`**: coercion would turn null into false
  and keep the tokens of a stolen account.
- **`src/index.ts` never imports `src/queue`**: `@spinajs/queue` is an optional peer behind the `./queue` entry.
- **Commands resolve their services inside `execute()`**, so `--help` works with a broken policy or database.

## Where a change reaches further

- **Stored formats**: hashes with `$sp<version>$` in front have to verify for ever; `users` skips `!expired` by its `!`.
  A secret purpose has at most 32 characters in `DbSecretStore`. Verify links already mailed hold the identity too.
- **A new `AuthnMailPurpose`** needs four things in `@spinajs/email`: a template, its entry in the config, its entry in
  the schema, and a member of `PasswordMailPurpose`, a copy of the union.
- **The class name `AuthnMailJob`** is a key of `queue.routing` in applications and in `users/src/mail/check.ts`.
- **Hook outputs**: `users/src/hooks/password-state.ts` reads the id and address of a reset.
- **Results are contracts of `@spinajs/authn`**, answered by `authn-http`. New audit reasons go into docs page 12.

## Old patterns

They break the rules of `using-di`, `using-log`, `using-queue` and `shared-helpers`. Do not copy or extend them:
`Deps` and `Options` constructor arguments and their accessors, `defaults.ts`, `AuditLog`, `ConcurrencyLimiter`,
`DeferredWork`, `authnMailDeliveryOf`, `new EmailCodes()`, `DI` in `policy.ts` and `queue/dispatcher.ts`, the
`authn-mail` route.

A constructor that takes services (`...Deps`, `...Options`) is kept for existing tests. Do not add fields to it or copy
it. A new test builds the service in a child container. Only `Argon2PasswordHasher` is documented for use with `new`.
