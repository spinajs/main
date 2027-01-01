# Sign users in with a passkey

Log a user in with a passkey and no password: the browser asks for a challenge, the authenticator signs it, and the server answers like a password login, with a session cookie. A passkey with user verification (PIN or biometrics) gives an `aal2` session at once, so no second factor follows.

## When to use

- A login page with a "Sign in with a passkey" button, or passkeys offered in the username field's autofill.
- Users who registered a passkey ([Let a signed-in user register a passkey](01-register-a-passkey.md)) and should skip the password and the TOTP code.
- A test or a script that must prove the passkey login works without a browser.

## What you need

- Packages: `@spinajs/authn-webauthn` with its ORM stores, `@spinajs/authn`, `@spinajs/authn-http`; setup as in [the first recipe](01-register-a-passkey.md).
- `{ name: 'passkey', service: 'PasskeyStrategy' }` in `authn.strategies`.
- For the test below: `@spinajs/testing` and `@spinajs/authn-testing` (`SoftAuthenticator`).

## Steps

1. Ask for a challenge. The call is anonymous and answers `{ challengeId, options }`. The options list no credentials, so the authenticator offers every passkey it holds for your `rpId`.
2. Pass `options` to the authenticator.
3. Send the signed response to `POST /auth/passkeys/login`. A success answers 200 with the principal summary and sets the session cookie, as `POST /auth/login` does; any failure is the same 401 login failure.

```ts
import { startAuthentication } from '@simplewebauthn/browser';

async function signInWithPasskey(): Promise<boolean> {
  const begin = await fetch('/auth/passkeys/challenge', { method: 'POST' });
  if (!begin.ok) return false; // 429 or 503 carry Retry-After
  const { challengeId, options } = await begin.json();

  const response = await startAuthentication({ optionsJSON: options });

  const login = await fetch('/auth/passkeys/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, response }),
  });
  return login.ok;
}
```

4. Prove the flow in a test. `createTestApp` starts an app on the memory stores, and `SoftAuthenticator` (a software authenticator that plays the browser) runs the whole ceremony in-process.

```ts sample
import assert from 'node:assert/strict';
import { AuthenticationStrategy, PasskeyService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import { SoftAuthenticator } from '@spinajs/authn-testing';
import type { SoftCreationOptions, SoftRequestOptions } from '@spinajs/authn-testing';
import { MemoryWebAuthnChallengeStore, MemoryWebAuthnCredentialStore, WebAuthnChallengeStore, WebAuthnCredentialStore } from '@spinajs/authn-webauthn';
import { createTestApp } from '@spinajs/testing';

const ORIGIN = 'https://app.example.test';
const ALICE: IdentityRef = { type: 'user', id: '6c1e0f7a-3b52-4d1e-9a2f-0c8b7d4e5f61' };

const ctx = (purpose: AuthnContext['purpose']): AuthnContext => ({ now: new Date(), purpose });

export async function passkeyLoginWorks(): Promise<void> {
  const app = await createTestApp({
    scope: 'child',
    config: { authn: { webauthn: { rpId: 'app.example.test', rpName: 'Example', origins: [ORIGIN] } } },
    register: (container) => {
      container.register(MemoryWebAuthnCredentialStore).as(WebAuthnCredentialStore);
      container.register(MemoryWebAuthnChallengeStore).as(WebAuthnChallengeStore);
    },
  });
  try {
    const passkeys = await app.resolve(PasskeyService);
    const strategy = await app.resolve(AuthenticationStrategy);
    const phone = new SoftAuthenticator({ seed: 'alice-phone' });

    const creation = await passkeys.registrationOptions(ALICE, ctx('request'));
    const attestation = phone.create(creation.options as unknown as SoftCreationOptions, ORIGIN);
    assert.ok((await passkeys.register(ALICE, { challengeId: creation.challengeId, response: attestation, name: 'Phone' }, ctx('request'))).ok);

    const login = await passkeys.challenge(ctx('login'));
    const assertion = phone.get(login.options as unknown as SoftRequestOptions, ORIGIN);
    const outcome = await strategy.verify({ kind: 'webauthn', challengeId: login.challengeId, response: assertion }, ctx('login'));
    assert.ok(outcome.ok);
    assert.deepEqual(outcome.identity, ALICE);
    assert.equal(outcome.assurance, 'aal2');

    // The same assertion again: the challenge is used up.
    const replay = await strategy.verify({ kind: 'webauthn', challengeId: login.challengeId, response: assertion }, ctx('login'));
    assert.equal(replay.ok, false);
  } finally {
    await app.dispose();
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as AuthnPasskeyController
  participant A as AuthnService
  participant St as PasskeyStrategy
  B->>C: POST /auth/passkeys/challenge
  C->>C: count the ip in the login throttle
  C-->>B: 200 challengeId and request options
  B->>B: navigator.credentials.get()
  B->>C: POST /auth/passkeys/login challengeId, response
  C->>A: authenticate kind webauthn
  A->>St: verify(credentials, ctx)
  St->>St: take challenge, verify signature, advance counter
  St-->>A: identity, method webauthn, aal1 or aal2
  A-->>C: success and a session
  C-->>B: 200 principal summary + session cookie
```

- `PasskeyStrategy` takes the challenge before anything else, so a challenge works once. A registration or MFA challenge never logs in.
- The stored credential decides who logs in. A user handle sent by the authenticator must match its owner; an unknown credential id is checked against a key nobody holds, so it costs as much as a known one.
- The signature counter moves by compare-and-set: a cloned authenticator or a replayed assertion fails. Authenticators that keep the counter at 0 are accepted while it stays 0.
- `assurance` is `aal2` when the authenticator verified the user, else `aal1`. The default MFA policy asks no second factor for the `webauthn` method.

See [Passkey login](../02-passkey-login.md) for every check.

## Variations

- **Passkeys in the autofill.** Request a challenge on page load and call `startAuthentication({ optionsJSON: options, useBrowserAutofill: true })` with an `<input autocomplete="username webauthn">` on the page. The browser lists the passkeys under the username field. Fetch a new challenge when the old one nears `authn.webauthn.challengeTtlSeconds`.
- **Sign in again before a sensitive action.** The same two calls over an active session start a new one with a fresh `authenticatedAt`, so the next [`FreshAuth`](../../authn-http/05-policies.md#fresh-authentication) routes pass. This is the way for an account with no password. The session data of the old session is gone.
- **Log in from code.** `AuthnService.authenticate({ kind: 'webauthn', challengeId, response }, ctx)` runs the strategy with the throttle, the audit and the session; see [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md).
- **Refuse logins without user verification.** `authn.webauthn.userVerification: 'required'`: an assertion without the user-verified flag fails, so every passkey login is `aal2`.
- **Test a cloned key.** `new SoftAuthenticator({ seed: 'alice-phone', counter: 0 })` behaves like a passkey provider that never counts; two instances with the same seed and a non-zero counter act as a clone.

## Pitfalls

- **429 or 503 on the challenge.** An anonymous challenge counts in the `login` throttle on the client ip, and the route answers 503 `challenge_store_full` while `authn.webauthn.challenges.maxRows` challenges are stored. Both carry `Retry-After`. Autofill pages that ask for a challenge on every load spend the throttle faster.
- **Expecting a reason on failure.** A wrong origin, an expired challenge and an unknown passkey all answer the same 401, and the [audit](../../authn/06-audit-events.md) records each as a `login` failure with reason `invalid_credentials`. When every passkey login fails, check `origins` and `rpId` against the page's origin first.
- **A passkey login still asks for TOTP.** It does not by default. It does when you list `webauthn` in `authn.mfa.policy.methods`; leave it out.
- **Using a challenge twice.** A second `POST /auth/passkeys/login` with the same `challengeId` fails; ask for a new challenge each attempt.

## See also

- [Passkey login](../02-passkey-login.md)
- [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md)
- [Stores](../05-stores.md#in-tests)
- [Ask for a security key after the password](03-security-key-as-second-factor.md)
