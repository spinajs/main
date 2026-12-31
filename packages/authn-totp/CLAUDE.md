# @spinajs/authn-totp

For editing this package. Usage, configuration and each flow step by step:
[docs/authn-totp/README.md](../../docs/authn-totp/README.md).

A mistake here lets a used or stolen code in, or locks every enrolled user out. The rows it writes cannot be rebuilt:
only the user's phone holds the other copy of a secret.

## Test

From this directory, no server needed (in-memory sqlite):
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/v3/<file>.test.ts --grep "<name>" --bail`.
Most files are in `test/v3`; `hooks`, `otp-url` and `cli-orm-boot` are in `test`.

- `entry.test.ts` and `cli-orm-boot.test.ts` start processes over the built `lib/`: build this package first.
- `totp-step.test.ts` freezes the time with `FakeClock`. A code is valid for its time step only, and confirming spends
  that step: tick the clock before you verify again.
- A class built with `new` and a deps object gets no injected property. A change to an injected one needs a test that
  resolves from DI, like the last cases of `totp-step.test.ts` and `config-schema.test.ts`.

## Invariants

- **Spend the time step before you confirm.** `acceptStep` decides which of two equal codes counts, and `confirm`
  always gets the `secretEnc` the code was checked against, so a begin in between makes it fail ("confirm fails
  closed ...").
- **`put` never overwrites a confirmed row**, also when the confirmation lands while `beginEnrolment` runs. The read
  before it only refuses early ("a begin whose put lands after a confirmation ...").
- **A secret that does not decrypt is a server fault, never a wrong code** (`UnexpectedServerError`). Answered as a
  wrong code, a lost key looks like users who mistype.
- **Catch `TotpRecoveryCodesNotIssued` before `TotpAlreadyEnrolled`**, its base class. It means that this call did enrol
  the user, so it is audited as a success.
- **The identity comes from the restored session**, never from an argument. Only `adminReset` takes a target, and its
  caller has checked the right to touch it.
- **A pending session may only begin and confirm, and only while the user has no second factor.** The login accepts any
  enrolled step, so a password thief could otherwise add their own factor.
- **Every code check counts in the `mfa` throttle first**, after the action hooks: a refused action counts nothing.
- **Hooks and events get outcomes only.** The provisioning URI holds the secret, so each hooked action hands back
  `{ ok: true }` and keeps the real result aside ("no hook sees the provisioning URI or a recovery code").
- **The step name `totp` is stored data.** It is part of the row key and of the authenticated data of the cipher text: a
  new name makes every stored secret unreadable.
- **The root entry loads only `/cipher`, `/identity` and `/recovery-codes` of authn-orm**; from its main entry it may
  import types only. The main entry registers a migration, tables and default services in every app that loads this
  package. `src/db.ts` is the place for it.
- **`adminReset` works with the step and `AuthnAudit` alone.** `authn:mfa-reset` runs without sessions, throttle and
  `AuthnService`, so those injections stay optional.

## Where a change reaches further

- **`MfaSecretStore`:** `DbMfaStore` in authn-orm, `runMfaStoreConformance` in authn-testing, stores of applications.
- **A result code of `TotpService`:** the contract types in `authn/src/contracts/mfa.ts` and `totpRefusal` in
  `authn-http/src/mfa/fields.ts`, which turns it into a status.
- **An action or its input:** `HookActions` in `src/hooks.ts` and the table in `docs/authn-totp/10-action-hooks.md`.
- **`enabled()` compares the exact class:** it decides whether the routes of authn-http answer or give 404.

## Old patterns

They break the rules of `using-di` and "Use what the framework has". Do not copy or extend them:
`TotpServiceDeps`, `TotpMfaStepDeps` and the `deps.x ?? this.X ?? missing()` getters, `MfaKeyRing` and `mfaKeyRingFrom`,
the `let result` around `refusable`, `fresh()`, `ipv6Prefix()`, the recovery code methods of `MfaSecretStore`.

A constructor that takes services (`...Deps`) is kept for existing tests. Do not add fields to it or copy it. A new test
builds the service in a child container. Only `TotpService` is documented for use with `new`.
