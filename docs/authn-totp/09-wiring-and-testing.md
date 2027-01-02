# Wiring and testing

`TotpMfaStep` and `TotpService` get every dependency injected. A test registers its own store, without a database, and sets the key and the TOTP options in its configuration. `TotpService` also takes its dependencies through its constructor.

## How it works

### `TotpMfaStep`

| Dependency | From | When missing |
| --- | --- | --- |
| Secret store | the registered `MfaSecretStore` (optional injection) | each call throws `InvalidOperation` naming `@spinajs/authn-totp/db` |
| Key ring | `cipherKeyRingFrom` over `authn.mfa.encryptionKey`, built on the first call and kept | each call throws `InvalidOption` naming `authn.mfa.encryptionKey.secret` |
| Options | `authn.mfa.totp` | the schema fills the defaults |
| Identities | the registered `IdentityStore` (optional injection) | the `otpauth://` label is `id.id` instead of the email or name |

### `TotpService(deps?: TotpServiceDeps)`

1. DI builds the service with no arguments (`@Injectable(MfaEnrolmentService)`). The container that builds it injects `AuthnAudit`, every registered `MfaStep`, `Hooks`, and, as optional injections, `SessionIssuer`, `AuthnService` and `AuthnThrottle`.
2. A dependency given in `deps` wins over the injected one. Each method uses only what it needs, so `adminReset` runs with the step and `AuthnAudit` alone; a call that needs a missing dependency throws.

| Dependency | From `deps` | Injected when left out | When missing |
| --- | --- | --- | --- |
| `step` | `TotpMfaStep` | the first `TotpMfaStep` among the injected `MfaStep`s | `InvalidOperation`: `TotpService: no TotpMfaStep is registered` |
| `steps` | `MfaStep[]` | every registered `MfaStep` | `[]` |
| `sessions` | `SessionIssuer` | the registered `SessionIssuer` (optional) | `InvalidOperation` |
| `authn` | `AuthnService` | the registered `AuthnService` (optional) | `InvalidOperation` |
| `throttle` | `AuthnThrottle` | the registered `AuthnThrottle` (optional) | `InvalidOperation` |
| `listeners` | `AuthnEventListener[]`, delivered through `AuthnAudit.over(listeners)` | `AuthnAudit`, over every registered `AuthnEventListener` | |
| `maxAgeSeconds` | `number` | `authn.freshAuth.maxAgeSeconds` | |
| `hooks` | `Hooks` | the registered `Hooks` | no [action hook](10-action-hooks.md) runs |

3. `steps` is what "the identity is enrolled in no MFA step" checks against; see [Enrolment](02-enrolment.md).
4. `enabled(steps)`, the `MfaEnrolmentService` check, is true when `authn.mfa.encryptionKey.secret` is set and `steps` holds a step whose class is `TotpMfaStep` itself, not a subclass. `deps` does not change it.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| TOTP step | `MfaStep`, singleton | `TotpMfaStep` | | Register the services it injects. |
| Owner service | `MfaEnrolmentService`, singleton | `TotpService`, built by DI with no `deps` | | Construct `new TotpService(deps)` in tests or for per-container steps. |

## Important behaviour

- The singleton `TotpService` is built and injected in the container that owns its registration, the root after the package import. An app that registers MFA steps per child container passes `steps` (and `step`) itself.
- `@spinajs/authn-http` injects the `MfaEnrolmentService` as optional and serves its routes while `enabled(steps)` is true for the steps of the configured MFA policy. A subclass of `TotpMfaStep` listed in `authn.mfa.steps` turns them off (404).
- Both keep their injected services, and `TotpMfaStep` its key ring, for their lifetime. A test that swaps a registration after that needs a new app.
- `@spinajs/authn-testing` has the helpers the package's own tests use: `totp(secret, at, options)` computes a code, `parseOtpauth(uri)` reads the secret and options of a URI, and `FakeClock` controls `Date.now()`.

## Best practices

- Give each test an app of its own with `createTestApp` of `@spinajs/testing` and dispose it, so no test sees the store of another one.
- Pass `maxAgeSeconds` to `TotpService` in tests that check fresh auth, instead of changing the config.
- `new TotpService(deps)` gets no `@Autoinject` properties: pass every dependency the calls under test need, `listeners` included, or the call throws `InvalidOperation`.

## Examples

### Unit-test enrolment and replay protection without a database

```ts sample
import { MemoryMfaSecretStore, MfaSecretStore, TotpMfaStep } from '@spinajs/authn-totp';
import { parseOtpauth, totp } from '@spinajs/authn-testing';
import { createTestApp } from '@spinajs/testing';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export async function totpCodeWorksOnce(): Promise<void> {
  const app = await createTestApp({
    config: { authn: { mfa: { encryptionKey: { secret: randomBytes(32).toString('hex') }, totp: { issuer: 'Acme Test' } } } },
    register: (container) => container.register(MemoryMfaSecretStore).as(MfaSecretStore),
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
