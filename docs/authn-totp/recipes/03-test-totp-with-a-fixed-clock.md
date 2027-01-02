# Test TOTP codes, clock drift and replay with a fixed clock

TOTP codes change every 30 seconds, so a test that reads `Date.now()` passes or fails by luck. Run `TotpMfaStep` over an in-memory store, freeze `Date` with `FakeClock`, and compute the codes yourself with the `totp()` helper: then you can assert exactly which codes pass, including drift inside `window` and a replayed code.

## When to use

- Unit tests of your login or enrolment code that must run without a database.
- Proving what your `authn.mfa.totp` settings accept: `window`, `period`, `digits`.
- A QA or end-to-end account whose codes a test bot must be able to compute.

## What you need

- Packages: `@spinajs/authn-totp`, and as dev dependencies `@spinajs/authn-testing` (`FakeClock`, `MemoryRecoveryCodeStore`, `totp`, `parseOtpauth`) and `@spinajs/testing` (`createTestApp`).
- A test key in `authn.mfa.encryptionKey.secret`, a `MemoryMfaSecretStore` and a `MemoryRecoveryCodeStore`, all given to the test app; see [Wiring and testing](../09-wiring-and-testing.md).

## Steps

1. Install a `FakeClock` on `Date` and boot a test app with the two memory stores, a test key and explicit options. Resolve the step from it.
2. Enrol: `beginEnrolment` returns the `otpauth://` URI, `parseOtpauth` reads the secret back from it, and a code of the current time step confirms the enrolment.
3. Move the clock and check codes of chosen time steps with `totp(secret, at, options)`.

```ts sample
import { MfaSecretStore, RecoveryCodeStore } from '@spinajs/authn/contracts';
import { MemoryMfaSecretStore, TotpMfaStep } from '@spinajs/authn-totp';
import type { TotpOptions } from '@spinajs/authn-totp';
import { FakeClock, MemoryRecoveryCodeStore, parseOtpauth, totp } from '@spinajs/authn-testing';
import { createTestApp } from '@spinajs/testing';
import assert from 'node:assert/strict';

const OPTIONS: TotpOptions = { issuer: 'Acme Test', algorithm: 'SHA1', digits: 6, period: 30, window: 1, recoveryCodes: 10 };
const TEST_KEY = '0123456789abcdef'.repeat(4);

export async function totpAcceptsDriftAndRefusesReplay(): Promise<void> {
  const clock = new FakeClock(new Date('2026-03-02T09:00:00Z'));
  clock.install();
  const app = await createTestApp({
    config: { authn: { mfa: { encryptionKey: { secret: TEST_KEY }, totp: OPTIONS } } },
    register: (container) => {
      container.register(MemoryMfaSecretStore).as(MfaSecretStore);
      container.register(MemoryRecoveryCodeStore).as(RecoveryCodeStore);
    },
  });
  try {
    const step = await app.resolve(TotpMfaStep);
    const jane = { type: 'user', id: '3b1f2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d' };

    const { secret } = parseOtpauth((await step.beginEnrolment(jane)).provisioning);
    const codeAt = (offsetSeconds: number) => totp(secret, new Date(clock.now().getTime() + offsetSeconds * 1000), OPTIONS);
    const { recoveryCodes } = await step.confirmEnrolment(jane, codeAt(0));

    clock.advance(5 * 60_000);
    assert.equal(await step.verify(jane, codeAt(-60)), false, 'two steps behind is outside window 1');
    assert.equal(await step.verify(jane, codeAt(-30)), true, 'a phone 30 s slow still signs in');
    assert.equal(await step.verify(jane, codeAt(0)), true);
    assert.equal(await step.verify(jane, codeAt(0)), false, 'a code works once');
    assert.equal(await step.verify(jane, codeAt(30)), true, 'a phone 30 s fast still signs in');

    const [first] = recoveryCodes!;
    assert.equal(await step.verifyRecovery(jane, first.toLowerCase().replaceAll('-', ' ')), true);
    assert.equal(await step.verifyRecovery(jane, first), false, 'a recovery code works once');
  } finally {
    clock.uninstall();
    await app.dispose();
  }
}
```

## How it works

- `TotpMfaStep.verify` checks the code against `Date.now()` and `window` time steps on each side. `FakeClock.install()` replaces only `Date`; timers stay real, so `await` works as usual.
- A matching code gives its time step, and `MfaSecretStore.acceptStep` stores it only when it is above the last accepted one. That is why the order of the assertions matters: after the code of step T, every code of T or older is refused, even inside the window.
- `confirmEnrolment` spends the time step of its code too. The test moves the clock five minutes on, so the login codes belong to later steps.
- `confirmEnrolment` returns the recovery codes once, as `XXXX-XXXX-XXXX-XXXX`; `verifyRecovery` ignores case, dashes and spaces.
- `MemoryMfaSecretStore` and `DbMfaStore` of `@spinajs/authn-orm` pass the same store conformance suite, so the step behaves alike over both.

Detail: [The TOTP step at login](../03-login-verification.md), [Wiring and testing](../09-wiring-and-testing.md), [`@spinajs/authn-testing` test helpers](../../authn-testing/07-test-helpers.md).

## Variations

- **A QA account with a fixed secret.** `beginEnrolment` always draws a random secret. For an account a test bot signs in to, write a confirmed enrolment with a secret you choose through the store, encrypted with the app's key ring. The bot computes codes with `totp(secret, new Date())`; a tester adds the same secret to a phone with `npx spinajs authn:mfa-qr <secret> --label qa-bot@acme.example`. Seed test data only: this skips the audit and the enrolment checks of `TotpService`.

```ts sample
import { identityKey } from '@spinajs/authn-orm/identity';
import type { IdentityRef, MfaSecretStore } from '@spinajs/authn/contracts';
import type { CipherKeyRing } from '@spinajs/util/crypto';

/** Seeds a confirmed TOTP enrolment for a test account; `secret` is base32. */
export async function seedKnownTotp(store: MfaSecretStore, keys: CipherKeyRing, account: IdentityRef, secret: string): Promise<void> {
  const { enc, keyId } = keys.encrypt(`${identityKey(account)}|totp`, secret);
  if (!(await store.put(account, 'totp', enc, keyId)) || !(await store.confirm(account, 'totp', enc))) {
    throw new Error('the account is already enrolled; reset it first');
  }
}
```

- **Other settings.** Pass the options your app uses: with `period: 60` and `window: 0`, only the code of the current minute passes. Keep them within the schema ranges (`digits` 6 to 10, `period` 1 to 300, `window` 0 to 10, `recoveryCodes` 0 to 100): the test app refuses other values, as your app does.
- **Your own secret store.** Run `runMfaStoreConformance` of `@spinajs/authn-testing` against it. It checks the atomic `put`, `confirm` and `acceptStep` that replay protection relies on, and `runRecoveryCodeStoreConformance` does the same for a `RecoveryCodeStore` of your own; see [Conformance suites](../../authn-testing/03-conformance-suites.md#direct-store-and-service-runners).

```ts
runMfaStoreConformance('RedisMfaSecretStore conformance', async () => {
  await flushTestDatabase();
  return new RedisMfaSecretStore();
});
```

- **The owner service.** `app.resolve(TotpService)` gives `begin`, `confirm` and `disable`; register the `SessionIssuer`, `AuthnService` and `AuthnThrottle` they use in `register`. See [Wiring and testing](../09-wiring-and-testing.md#totpservice).

## Pitfalls

- **Forgetting `uninstall()`.** A faked `Date` leaks into the next test. Uninstall in `finally`, or in `afterEach`.
- **A code computed before `install()`.** It uses the real time, which is another time step than the one the step checks against.
- **Reusing one app across tests.** The step keeps its store and key ring, so an enrolment of one test reaches the next. Boot a new app per test.
- **Expecting the confirmation code to sign in.** Its time step is spent. Sign in with a code of a later step, as a forced first login must.
- **A real key in test code.** Use an obvious test value or `randomBytes(32).toString('hex')`, never the production `authn.mfa.encryptionKey`.

## See also

- [Wiring and testing](../09-wiring-and-testing.md)
- [Secret store](../06-secret-store.md)
- [CLI and QR codes](../08-cli-and-qr.md)
- [Get a user back in after a lost authenticator](02-recover-a-lost-authenticator.md)
- [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md)
