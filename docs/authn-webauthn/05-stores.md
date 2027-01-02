# Stores

| Contract | Memory | ORM (`@spinajs/authn-webauthn/db`) |
| --- | --- | --- |
| `WebAuthnCredentialStore` | `MemoryWebAuthnCredentialStore` | `DbWebAuthnCredentialStore`, table `authn_webauthn_credential` |
| `WebAuthnChallengeStore` | `MemoryWebAuthnChallengeStore` | `DbWebAuthnChallengeStore`, table `authn_webauthn_challenge` |

Recovery codes are in the `RecoveryCodeStore` of `@spinajs/authn/contracts`: `/db` brings [`DbRecoveryCodeStore`](../authn-orm/05-mfa-store.md#recovery-code-store) of `@spinajs/authn-orm`, and tests use `MemoryRecoveryCodeStore` of `@spinajs/authn-testing`.

The memory stores lose everything on restart and are not shared between processes: use them in tests and single-process tools only.

## `WebAuthnCredentialStore`

- `add(c)` throws `WebAuthnCredentialExists` for a credential id that is taken, by any identity.
- `get(credentialId)`, `listFor(identity)` (oldest first), `remove(identity, credentialId)` (false unless the identity holds it).
- `advance(credentialId, expected, next, at)` is a compare-and-set of the signature counter: false when the stored counter is not `expected`. It also records `lastUsedAt`.

`authn_webauthn_credential` is keyed by the SHA-256 of the credential id (`id_hash`), since a credential id may be up to 1023 bytes. The COSE public key is stored as base64url, the transports as a JSON array.

## `WebAuthnChallengeStore`

`put(c)` and `take(id, now)`: a challenge is taken once, and never after `expiresAt`. `DbWebAuthnChallengeStore.take` keeps a row only if its own delete removed it, so a challenge is taken once across processes; `put` purges expired rows in batches.

## Migration

`AuthnWebauthn_2026_10_21_00_00_00` creates both tables on the `default` connection. It runs with the app's other migrations: [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) (from `@spinajs/orm-cli`) in the deploy step. The `Orm` refuses to resolve until it is applied.

The ORM stores inject the `Orm`, so resolving one binds the models; it never applies the migration.

## In tests

```ts
import { RecoveryCodeStore } from '@spinajs/authn/contracts';
import { MemoryRecoveryCodeStore } from '@spinajs/authn-testing';
import { MemoryWebAuthnChallengeStore, MemoryWebAuthnCredentialStore, WebAuthnChallengeStore, WebAuthnCredentialStore } from '@spinajs/authn-webauthn';
import { DI } from '@spinajs/di';

DI.register(MemoryWebAuthnCredentialStore).as(WebAuthnCredentialStore);
DI.register(MemoryWebAuthnChallengeStore).as(WebAuthnChallengeStore);
DI.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
```

`SoftAuthenticator` of `@spinajs/authn-testing` plays the browser and the authenticator: one Ed25519 discoverable credential, `none` attestation, deterministic signatures for a given seed and challenge.
