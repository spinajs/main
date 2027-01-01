# Let a signed-in user register a passkey

Turn on passkeys, point the relying party at your domain and its origins, and let a signed-in user add a passkey from the browser in two calls. The passkey is stored as a public key only, and from then on the user can [sign in with it](02-sign-in-with-a-passkey.md).

## When to use

- You want passwordless sign-in, or a phishing-resistant credential next to the password.
- Your app runs on several hosts of one domain (`example.com`, `app.example.com`) and the same passkey must work on each.

## What you need

- Packages: `@spinajs/authn-webauthn`, `@spinajs/authn`, `@spinajs/authn-orm`, `@spinajs/orm`, and [`@spinajs/authn-http`](../../authn-http/README.md) for the routes.
- A user store such as `@spinajs/users`: `IdentityStore.display()` gives the email or name the authenticator shows next to the passkey.
- A password strategy (or another login method) for the first sign-in: a passkey is registered from a full session.
- In the browser, [`@simplewebauthn/browser`](https://simplewebauthn.dev/docs/packages/browser) or your own base64url conversion around `navigator.credentials.create()`.

## Steps

1. Import the package and its ORM stores in the app entry. `@spinajs/authn-webauthn/db` registers the stores and the `AuthnWebauthn_2026_10_21_00_00_00` migration.

```ts sample
import '@spinajs/authn-http';
import '@spinajs/authn-webauthn';
import '@spinajs/authn-webauthn/db';
```

2. List `PasskeyStrategy` in `authn.strategies` and `WebAuthnMfaStep` in `authn.mfa.steps`, and describe the relying party. The step makes the passkeys count as a [second factor](../04-second-factor.md) too: after a password login the user confirms with one. `rpId` is the registrable domain every origin belongs to; `origins` lists each exact origin (scheme, host and port) a ceremony may come from.

```ts sample
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'passkey', service: 'PasskeyStrategy' },
    ],
    mfa: { steps: [{ name: 'webauthn', service: 'WebAuthnMfaStep' }] },
    webauthn: {
      rpId: 'example.com',
      rpName: 'Example Shop',
      origins: ['https://example.com', 'https://app.example.com'],
    },
  },
};
```

3. Apply the migration in the deploy step with [`npx spinajs migrate-up`](../../orm/31-running-migrations.md#deploying-migrations). It creates `authn_webauthn_credential` and `authn_webauthn_challenge`.

4. In the browser, ask for creation options, let the authenticator create the passkey, and send the result back with a name the user picks. Both calls need the session cookie and a fresh login; when the login is older than `authn.freshAuth.maxAgeSeconds` the server answers 403 `fresh_auth_required`, and the client sends the password as `reauthPassword`. A user who already has a second factor confirms with it first: the answer is then 403 `fresh_mfa_required`, and the client calls `POST /auth/mfa/step-up` and retries.

```ts
import { startRegistration } from '@simplewebauthn/browser';

async function addPasskey(name: string, reauthPassword?: string): Promise<void> {
  const begin = await fetch('/user/passkeys/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reauthPassword ? { reauthPassword } : {}),
  });
  if (!begin.ok) throw new Error(`options: ${begin.status}`);
  const { challengeId, options } = await begin.json();

  const response = await startRegistration({ optionsJSON: options });

  const done = await fetch('/user/passkeys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, response, name }),
  });
  if (done.status === 409) throw new Error('This passkey is already registered');
  if (!done.ok) throw new Error(`register: ${done.status}`);
}
```

5. Show the answer of `POST /user/passkeys`: `{ id, name, transports, createdAt, lastUsedAt }`. It never carries the public key.

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as AuthnPasskeyController
  participant P as WebAuthnPasskeyService
  participant S as Credential and challenge stores
  B->>C: POST /user/passkeys/options + session cookie
  C->>C: fresh auth check
  C->>P: registrationOptions(identity, ctx)
  P->>S: put register challenge
  C-->>B: 200 challengeId and creation options
  B->>B: navigator.credentials.create()
  B->>C: POST /user/passkeys challengeId, response, name
  C->>P: register(identity, registration, ctx)
  P->>S: take challenge, verify attestation
  P->>P: authn.passkey.register hooks
  P->>S: add credential
  C-->>B: 200 id, name, transports, createdAt
```

- `registrationOptions()` asks for a discoverable credential (`residentKey: 'required'`) with `attestation: 'none'`, uses the identity's id as the WebAuthn user id and excludes the credentials the user already has, so the same authenticator is not registered twice.
- `register()` takes the challenge first: a challenge works once, only for the identity it was issued to, and only within `authn.webauthn.challengeTtlSeconds` (default 300). `@simplewebauthn/server` then checks the origin against `origins` and the rp id hash against `rpId`.
- Before the credential is stored, the `authn.passkey.register` [action hooks](../06-action-hooks.md) run; a refusal answers 403 `action_refused`. Every attempt is audited as `passkey.register`.

See [Passkey management](../03-passkey-management.md) for every answer and [Setup and configuration](../01-setup.md) for all `authn.webauthn` keys.

## Variations

- **Several hosts of one domain.** Set `rpId` to the shared parent domain and list every host in `origins`. A passkey registered on `app.example.com` then signs in on `example.com` too. The browser refuses an `rpId` that is not the origin's host or one of its parent domains.
- **Local development.** `rpId: 'localhost'` and `origins: ['http://localhost:3000']`; browsers accept plain `http` on `localhost` only.
- **Require a PIN or biometrics.** `authn.webauthn.userVerification: 'required'` refuses registrations and logins without user verification. The default `'preferred'` asks for it and accepts its absence.
- **Register from code.** `PasskeyService` (from `@spinajs/authn/contracts`) has the same two calls: `registrationOptions(identity, ctx)` and `register(identity, { challengeId, response, name }, ctx)`. Check fresh authentication yourself first, and `FreshAuthCheck.lacksRecentMfa` for a user who has a factor; see [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md).

## Pitfalls

- **No origin listed.** The default `origins` is `[]`, and with it no ceremony starts: `POST /user/passkeys/options` and `POST /auth/passkeys/challenge` answer 500, and the error in the log names `authn.webauthn.origins`.
- **A trailing slash or a path in an origin.** `https://example.com/` fails configuration validation: an origin is scheme, host and optional port only. Native Android origins (`android:apk-key-hash:...`) are refused too.
- **Changing `rpId` later.** Every registered passkey is scoped to the old `rpId` and stops working. Pick the parent domain from the start.
- **The routes answer 404.** They are off until a `PasskeyService` is registered and `authn.strategies` lists a strategy for `webauthn` credentials. Check the `passkey` entry.
- **Retrying a refused registration with the same challenge.** A failed or refused attempt uses its challenge up. Start again with `POST /user/passkeys/options`.
- **Calling from an API token.** The routes take the caller's own session only: a token or key gets 403 `session_required`, an impersonator 403 `impersonating`.

## See also

- [Setup and configuration](../01-setup.md)
- [Passkey management](../03-passkey-management.md)
- [Sign users in with a passkey](02-sign-in-with-a-passkey.md)
- [Let users manage their passkeys](04-manage-passkeys.md)
- [Fresh authentication](../../authn/09-fresh-authentication.md)
