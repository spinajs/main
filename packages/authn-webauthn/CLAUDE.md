# @spinajs/authn-webauthn

For editing this package. Usage, configuration and the ceremonies:
[docs/authn-webauthn/README.md](../../docs/authn-webauthn/README.md).

A mistake here logs someone in as another user, or makes registered keys useless. A user cannot repair a key: they
have to register it again, and without another way in they are locked out.

## Test

From this directory, no server needed (in-memory sqlite):
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

- `authenticator()` in `test/support/fixtures.ts` signs like a real key, with the same bytes on every run.
  `{ uv: false }` is a key without PIN, `counter` sets where it starts.
- `store.test.ts` runs each case on the memory and the sqlite store: put a store rule there, not in a test of one.
- `webauthnApp()` in `test/support/app.ts` starts an app on the memory stores and takes the fakes of a test, `bootDb()` in
  `test/support/db.ts` one on the ORM stores.
- The routes run only in authn-http: the whole `test/v3-app/behaviour/behaviour.test.ts`, with memory stores. A new class
  that keeps a store goes into `uncache` in `webauthn-harness.ts` beside it, or its cases share one store.

## Invariants

- **Every ceremony goes through `WebAuthnCeremonyService`.** The passkey service, the second factor and the login only
  read the request and shape the answer.
- **Take the challenge first, and use it up also when it does not fit.** Its `takeChallenge` checks purpose and identity
  after the delete, so nobody can try one challenge twice. A store accepts it only when its own delete removed the row.
- **A challenge is good for one purpose.** A registration or second-factor challenge must never log in
  ("a registration or MFA challenge does not log in").
- **An unknown credential goes through the same verification**, against a key nobody holds, or the answer time tells
  which keys are registered ("an unknown credential id fails invalid_credentials through the same verification ...").
- **The identity comes from the stored credential**, never from the response. A user handle in the response may only
  confirm it.
- **`advance` is the last check and compares the old counter.** Two answers with the same counter: one passes. A counter
  that stays 0 is a key that does not count, and is accepted.
- **Two values sit in the user's authenticator:** `rpId` and the user handle (`userHandleOf`, the bytes of the identity
  id). Another `rpId` orphans every key, another handle every passkey.
- **`id_hash` is the SHA-256 hex of the credential id**, because an id can be longer than an index allows.
  `credential-key-vector.test.ts` pins it: another digest orphans every row.
- **In `PasskeyService.register` the hooks run after the attestation verifies and before `add`**, so a hook sees a real
  credential id and can still refuse it.
- **No event or log line carries a challenge, a public key or an attestation** ("no event carries ..."). The error
  messages of `@simplewebauthn/server` quote the challenge: do not log them as they are.
- **The ORM stores load only from `/db`.** The root entry takes `/identity` and `/recovery-codes` of authn-orm: its main
  entry registers a migration, tables and default services. No test pins this here.
- **The purge query needs its `orderBy`:** SQL Server pages only with one. Postgres returns `counter` as a string.

## Where a change reaches further

- **`src/contracts.ts` is a frozen entry point:** a change needs `node scripts/api-snapshot.mjs --update` from the root,
  which rewrites `etc/authn-webauthn.api.md`.
- **`PasskeyChallengesFull`:** `AuthnPasskeyController` in authn-http answers it with 503.
- **The JSON the step takes in `verify`:** `POST /auth/mfa/verify` in authn-http carries it as `code`.
- **A column:** a new migration, the model, `COLUMNS` in `src/store/orm.ts` and `docs/authn-webauthn/05-stores.md`.
- **A new method on a store contract** breaks stores of applications. Give it a default.

## Old patterns

They break the rules of `using-di`, `using-orm` and `shared-helpers`. Do not copy or extend them:
`WebAuthnRecoveryCodeStore`, and the constructor argument of `DbWebAuthnRecoveryCodeStore` in `store/orm.ts`.
