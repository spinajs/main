# Wiring and testing

`TotpMfaStep` and `TotpService` get every dependency injected. A test registers its own stores, without a database, and sets the key and the TOTP options in its configuration.

## How it works

### `TotpMfaStep`

| Dependency | From | When missing |
| --- | --- | --- |
| Secret store | the registered `MfaSecretStore` (optional injection) | each call throws `InvalidOperation` naming `@spinajs/authn-orm` |
| Recovery codes | the registered `RecoveryCodeStore` (optional injection) | each call throws `InvalidOperation` naming `@spinajs/authn-orm` |
| Key ring | `cipherKeyRingFrom` over `authn.mfa.encryptionKey`, built on the first call and kept | each call throws `InvalidOption` naming `authn.mfa.encryptionKey.secret` |
| Options | `authn.mfa.totp` | the schema fills the defaults |
| Identities | the registered `IdentityStore` (optional injection) | the `otpauth://` label is `id.id` instead of the email or name |

### `TotpService`

Each method uses only what it needs, so `adminReset` runs with the step and `AuthnAudit` alone, as in the CLI.

| Dependency | From | When missing |
| --- | --- | --- |
| TOTP step | the first `TotpMfaStep` among the registered `MfaStep`s | each owner method and `adminReset` throw `InvalidOperation`: `TotpService: no TotpMfaStep is registered` |
| Steps | every registered `MfaStep`; "the identity is enrolled in no MFA step" checks against them, see [Enrolment](02-enrolment.md) | |
| Sessions | the registered `SessionIssuer` (optional injection) | the owner methods throw `InvalidOperation` |
| Re-authentication | the registered `AuthnService` (optional injection) | a call with `reauth` on a stale session throws `InvalidOperation` |
| Throttle | the registered `AuthnThrottle` (optional injection) | `confirm` and `disable` throw `InvalidOperation` |
| Audit | `AuthnAudit`, over every registered `AuthnEventListener` | |
| Age of a fresh login | `authn.freshAuth.maxAgeSeconds` | the schema fills the default |
| Hooks | the registered `Hooks`, see [Action hooks](10-action-hooks.md) | |

`enabled(steps)`, the `MfaEnrolmentService` check, is true when `authn.mfa.encryptionKey.secret` is set and `steps` holds a step whose class is `TotpMfaStep` itself, not a subclass.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| TOTP step | `MfaStep`, singleton | `TotpMfaStep` | | Register the services it injects. |
| Owner service | `MfaEnrolmentService`, per child container | `TotpService` | | Register the services it injects. |

## Important behaviour

- Each child container gets a `TotpService` of its own, built with the services that container resolves.
- `@spinajs/authn-http` injects the `MfaEnrolmentService` as optional and mounts its routes when `enabled(steps)` is true at start for the steps of the configured MFA policy. A subclass of `TotpMfaStep` listed in `authn.mfa.steps` turns them off (404).
- Both keep their injected services, and `TotpMfaStep` its key ring, for their lifetime. A test that swaps a registration after that needs a new app.
- `@spinajs/authn-testing` has the helpers the package's own tests use: `totp(secret, at, options)` computes a code, `parseOtpauth(uri)` reads the secret and options of a URI, and `FakeClock` controls `Date.now()`.

## Best practices

- Give each test an app of its own with `createTestApp` of `@spinajs/testing` and dispose it, so no test sees the store of another one.
- To test fresh auth, set `authn.freshAuth.maxAgeSeconds` in the configuration of the test app.

## Examples

### Unit-test enrolment and replay protection without a database

```ts sample
import { MfaSecretStore, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { MemoryMfaSecretStore, TotpMfaStep } from '@spinajs/authn-totp';
import { MemoryRecoveryCodeStore, parseOtpauth, totp } from '@spinajs/authn-testing';
import { createTestApp } from '@spinajs/testing';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export async function totpCodeWorksOnce(): Promise<void> {
  const app = await createTestApp({
    config: { authn: { mfa: { encryptionKey: { secret: randomBytes(32).toString('hex') }, totp: { issuer: 'Acme Test' } } } },
    register: (container) => {
      container.register(MemoryMfaSecretStore).as(MfaSecretStore);
      container.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
    },
  });
  try {
    const step = await app.resolve(TotpMfaStep);
    const jane = { type: 'user', id: '3b1f2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' };

    const { provisioning } = await step.beginEnrolment(jane);
    const otp = parseOtpauth(provisioning);
    const { recoveryCodes } = await step.confirmEnrolment(jane, totp(otp.secret, new Date(), otp));
    assert.equal(recoveryCodes?.length, 10);

    // confirmEnrolment spent the current time step; a code of the next one is inside window 1.
    const next = totp(otp.secret, new Date(Date.now() + 30_000), otp);
    assert.equal(await step.verify(jane, next), true);
    assert.equal(await step.verify(jane, next), false);
  } finally {
    await app.dispose();
  }
}
```

## Related

- [Secret store](06-secret-store.md): `MemoryMfaSecretStore` and custom stores.
- [Encryption keys](07-encryption-keys.md): the key ring and key rotation.
- [`@spinajs/authn-testing`](../authn-testing/README.md): the behaviour suites and helpers for authn packages.
