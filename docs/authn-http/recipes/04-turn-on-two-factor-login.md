# Turn on two-factor login with an authenticator app

Let users add an authenticator app (TOTP) from their account page, ask enrolled users for a code after the password, and give them recovery codes for a lost phone. The routes under `/user/mfa` and `/auth/mfa` switch on by themselves once TOTP is configured; you write the screens.

## When to use

- Users should be able to protect their account with a second factor.
- Some users (admins, everyone) must enrol at their next login.
- Routes behind `MfaSatisfied` need users who can step up ([Ask for the password or a second factor before a sensitive route](03-ask-again-before-a-sensitive-route.md)).

## What you need

- Packages: `@spinajs/authn-http` set up as in [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md), [`@spinajs/authn-totp`](../../authn-totp/README.md) and [`@spinajs/authn-orm`](../../authn-orm/README.md) (its migration creates the TOTP tables).
- `authn.mfa.encryptionKey.secret`: 32 random bytes as 64 hex characters, from a secret source. It encrypts the TOTP secrets at rest.

## Steps

1. Load TOTP and its database store, list the step and set the key. `@spinajs/authn-http` does not depend on TOTP: it finds `TotpService` through the `MfaEnrolmentService` contract, and serves the enrolment routes only while the configured MFA policy lists `TotpMfaStep` and the key is set. Otherwise they answer 404.

```ts
// app entry, next to the imports of recipe 1
import '@spinajs/authn-totp';
import '@spinajs/authn-totp/db';
```

```ts
// config/authn.ts
export default {
  authn: {
    mfa: {
      steps: [{ name: 'totp', service: 'TotpMfaStep' }],
      encryptionKey: { secret: process.env.MFA_KEY },
      totp: { issuer: 'Acme Portal' },
    },
  },
};
```

2. Build the enrolment screen. `POST /user/mfa` returns the `otpauth://` URI to show as a QR code; it needs a login within `authn.freshAuth.maxAgeSeconds` or the password as `reauthPassword`. `POST /user/mfa/confirm` with the first code from the app finishes the enrolment and returns the recovery codes, once.

```ts sample
const json = { 'Content-Type': 'application/json' };

export interface MfaStatus {
  steps: { name: string; enrolled: boolean }[];
}

export async function mfaStatus(): Promise<MfaStatus | null> {
  const res = await fetch('/user/mfa', { credentials: 'include' });
  // 404: TOTP is not configured on the server.
  return res.ok ? ((await res.json()) as MfaStatus) : null;
}

/** The otpauth URI to render as a QR code, or the error code that tells the page what to ask for. */
export async function beginEnrolment(reauthPassword?: string): Promise<{ provisioning: string } | { error: unknown }> {
  const res = await fetch('/user/mfa', {
    method: 'POST',
    credentials: 'include',
    headers: json,
    body: JSON.stringify(reauthPassword === undefined ? {} : { reauthPassword }),
  });
  const body = (await res.json().catch(() => null)) as { provisioning?: string; error?: unknown } | null;
  if (res.ok && body?.provisioning) return { provisioning: body.provisioning };
  // 403 fresh_auth_required: ask for the password and call again; 403 fresh_mfa_required: the user has another factor, so
  // step up with it first; 409 mfa_enrolled: already done.
  return { error: body?.error ?? res.status };
}

/** The recovery codes to show once, or null for a wrong code. */
export async function confirmEnrolment(code: string): Promise<string[] | null> {
  const res = await fetch('/user/mfa/confirm', { method: 'POST', credentials: 'include', headers: json, body: JSON.stringify({ code }) });
  return res.ok ? ((await res.json()) as { recoveryCodes: string[] }).recoveryCodes : null;
}
```

3. Ask for the code at login. From now on a password login of an enrolled user answers `{ "MfaRequired": ["totp"], "MfaEnrol": [] }` with a pending session. The client sends the code to `POST /auth/mfa/verify`, or a recovery code to `POST /auth/mfa/recovery` ([`finishSignIn` of recipe 1](01-sign-users-in-from-a-browser-app.md#steps)).

```ts sample
const json = { 'Content-Type': 'application/json' };

/** A user who lost the phone: one recovery code finishes the login and is spent. */
export async function signInWithRecoveryCode(code: string): Promise<boolean> {
  const res = await fetch('/auth/mfa/recovery', { method: 'POST', credentials: 'include', headers: json, body: JSON.stringify({ code }) });
  return res.ok;
}
```

4. Force enrolment where it is required. With `authn.mfa.policy.forceForRoles: ['admin']` (or `force: true` for everyone), a forced user who has no factor yet gets `"MfaEnrol": ["totp"]` at login. The pending session may then call only `POST /user/mfa` and `POST /user/mfa/confirm`, without a password, and finishes the login with a code through `POST /auth/mfa/verify`.

```ts sample
const json = { 'Content-Type': 'application/json' };

type Prompt = { showQr(uri: string): Promise<string>; showRecoveryCodes(codes: string[]): Promise<void>; askCode(): Promise<string> };

/** Runs after POST /auth/login answered MfaEnrol: ["totp"]. */
export async function enrolDuringLogin(ui: Prompt): Promise<boolean> {
  const begin = await fetch('/user/mfa', { method: 'POST', credentials: 'include', headers: json, body: '{}' });
  if (!begin.ok) return false;
  const { provisioning } = (await begin.json()) as { provisioning: string };

  const first = await ui.showQr(provisioning);
  const confirm = await fetch('/user/mfa/confirm', { method: 'POST', credentials: 'include', headers: json, body: JSON.stringify({ code: first }) });
  if (!confirm.ok) return false;
  await ui.showRecoveryCodes(((await confirm.json()) as { recoveryCodes: string[] }).recoveryCodes);

  // Enrolling does not finish the login: the pending session still needs a code.
  const verify = await fetch('/auth/mfa/verify', { method: 'POST', credentials: 'include', headers: json, body: JSON.stringify({ code: await ui.askCode() }) });
  return verify.ok;
}
```

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant E as /user/mfa routes
  participant L as /auth routes
  participant T as TotpService
  B->>E: POST /user/mfa { reauthPassword? }
  E->>T: begin
  E-->>B: 200 { provisioning: "otpauth://..." }
  B->>E: POST /user/mfa/confirm { code }
  E->>T: confirm
  E-->>B: 200 { recoveryCodes }
  B->>L: POST /auth/login { login, password }
  L-->>B: 200 { MfaRequired: ["totp"], MfaEnrol: [] } + pending cookie
  B->>L: POST /auth/mfa/verify { code }
  L-->>B: 200 principal summary at aal2 + cookie with a new id
```

- The gate of the enrolment routes asks per request whether an `MfaEnrolmentService` is registered and is enabled for the steps of the MFA policy. For `TotpService` that means `TotpMfaStep` itself (not a subclass) is listed and the encryption key is set.
- The enrolment routes act only on the caller's own account and need a browser session: a token caller gets 403 `session_required`, an impersonator 403 `impersonating`.
- The MFA policy decides who must pass the step at login: by default users enrolled in it, plus the users `force` or `forceForRoles` name. A passed step elevates the session to `aal2` under a new id.
- `POST /auth/mfa/verify` and `/auth/mfa/recovery` count each code in the `mfa` throttle; a refused code answers the login failure 401, with `Retry-After` only when throttled, and the session stays pending.

Details: [MFA enrolment routes](../13-mfa-enrolment-routes.md), [Login, logout and MFA routes](../08-login-logout-and-mfa-routes.md#mfa-completion), [`@spinajs/authn-totp` setup](../../authn-totp/01-setup.md).

## Variations

- **Turn it off or renew the codes.** `POST /user/mfa/disable` with `{ code, reauthPassword? }` (a TOTP or recovery code) removes the factor; `POST /user/mfa/recovery-codes` with `{ reauthPassword? }` issues new codes and voids the old ones. The user confirms with a code first: without one in the last `authn.freshAuth.maxAgeSeconds` the answer is 403 `fresh_mfa_required`, and the client calls `POST /auth/mfa/step-up` and retries.
- **A user locked out.** An administrator resets the factor through `POST /authn/admin/users/:uuid/mfa-reset` ([Credential admin routes](../16-credential-admin-routes.md)).
- **Mailed codes instead of an app.** `EmailCodeMfaStep` of `@spinajs/authn-local` delivers its code by mail: the client calls `POST /auth/mfa/challenge` after login to send it ([Email codes](../../authn-local/15-email-codes.md)).
- **Who must pass, by rule.** Method lists, forced roles and a policy of your own: [Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md).
- **Passkeys.** WebAuthn credentials come from [`@spinajs/authn-webauthn`](../../authn-webauthn/README.md).

## Pitfalls

- **Losing the recovery codes.** They are shown once, by confirm and by regeneration. Make the user save them before leaving the screen.
- **Subclassing `TotpMfaStep`.** The enrolment routes look for the class itself, so a subclass in `authn.mfa.steps` turns them off (404).
- **Changing `digits`, `period` or `algorithm` after users enrolled.** Authenticator apps keep the values they scanned, so every code stops matching.
- **Removing the step while users are enrolled.** Their password login is refused until the enrolments are removed ([setup](../../authn-totp/01-setup.md#important-behaviour)).
- **Treating a confirmed forced enrolment as a login.** The pending session still has to pass `POST /auth/mfa/verify`.

## See also

- [MFA enrolment routes](../13-mfa-enrolment-routes.md)
- [`@spinajs/authn-totp`](../../authn-totp/README.md)
- [Add a second factor of your own](../../authn/recipes/04-add-a-second-factor.md)
- [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md)
