# Let users sign in with a mailed code

Mail a 6-digit one-time code to the account's verified address and accept it in two places: as a way to log in without a password, and as a second factor after the password. Both come from config plus a little code for enrolment; the HTTP routes ship in `@spinajs/authn-http`.

## When to use

- Users forget passwords often, and a code by mail is an acceptable login for your app.
- You want a second factor that needs no authenticator app.
- Some users cannot use TOTP, but every account has a verified mailbox.

## What you need

- Packages: `@spinajs/authn-local`, `@spinajs/authn`, `@spinajs/authn-http`, `@spinajs/users`, `@spinajs/email` and a mail transport.
- [`@spinajs/authn-orm`](../../authn-orm/README.md): `DbSecretStore` keeps the codes, and `DbMfaEnrolmentMarks` the second-factor enrolments ([MFA store](../../authn-orm/05-mfa-store.md)).
- Verified addresses: an identity store that reports `addressVerified` (`@spinajs/users` does) and the verification mail of [Address verification](../14-address-verification.md). A code is never mailed to an address the store marks unverified.

## Steps

1. List the strategy and the step, and keep `local` for passwords. A code login asks for no second factor: `authn.mfa.policy.methods` defaults to `['password']`. To ask for another factor, set it to `['password', 'email-code']` and list a step next to `email-code`, such as TOTP: the mailed code is not its own second factor, and a user with no other step signs in with the password.

```ts
// config/authn.ts in your app
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'email-code', service: 'EmailCodeStrategy' },
    ],
    mfa: {
      steps: [{ name: 'email-code', service: 'EmailCodeMfaStep' }],
    },
    local: { emailCode: { ttlSeconds: 600 } },
  },
};
```

2. Log in with a code. The client asks for a code, then posts it. `POST /auth/code/request` answers 202 whether or not the account exists; `POST /auth/code/login` answers like `POST /auth/login`, with the session cookie.

```http
POST /auth/code/request HTTP/1.1
Content-Type: application/json

{ "login": "anna@example.com" }
```

```http
POST /auth/code/login HTTP/1.1
Content-Type: application/json

{ "login": "anna@example.com", "code": "482913" }
```

3. Let users turn on the code as a second factor. No route enrols it yet, so call `EmailCodeMfaStep` from your own route, after your own fresh-authentication check. `beginEnrolment()` mails a code; `confirmEnrolment()` checks it and stores the enrolment mark.

```ts sample
import { DI } from '@spinajs/di';
import type { IdentityRef } from '@spinajs/authn';
import { EmailCodeAddressUnverified, EmailCodeAlreadyEnrolled, EmailCodeInvalid, EmailCodeMfaStep, EmailCodeThrottled } from '@spinajs/authn-local';

export type EnrolmentAnswer =
  | { status: 'code_sent'; sentTo: string }
  | { status: 'enrolled' }
  | { status: 'already_enrolled' }
  | { status: 'verify_address_first' }
  | { status: 'wait'; retryAfterSeconds: number }
  | { status: 'wrong_code' };

/** Mails the enrolment code; `sentTo` is the masked address, such as `a***@example.com`. */
export async function startEmailCodeEnrolment(user: IdentityRef): Promise<EnrolmentAnswer> {
  const step = await DI.resolve(EmailCodeMfaStep);
  try {
    const { provisioning } = await step.beginEnrolment(user);
    return { status: 'code_sent', sentTo: provisioning };
  } catch (err) {
    if (err instanceof EmailCodeAlreadyEnrolled) return { status: 'already_enrolled' };
    if (err instanceof EmailCodeAddressUnverified) return { status: 'verify_address_first' };
    if (err instanceof EmailCodeThrottled) return { status: 'wait', retryAfterSeconds: err.retryAfterSeconds };
    throw err;
  }
}

export async function confirmEmailCodeEnrolment(user: IdentityRef, code: string): Promise<EnrolmentAnswer> {
  const step = await DI.resolve(EmailCodeMfaStep);
  try {
    await step.confirmEnrolment(user, code);
    return { status: 'enrolled' };
  } catch (err) {
    if (err instanceof EmailCodeInvalid) return { status: 'wrong_code' };
    if (err instanceof EmailCodeAlreadyEnrolled) return { status: 'already_enrolled' };
    throw err;
  }
}
```

4. Pass the second factor at login. A password login of an enrolled user answers `{ "MfaRequired": ["email-code"] }` with a pending session. The client calls [`POST /auth/mfa/challenge`](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfachallenge) to get the code mailed, then `POST /auth/mfa/verify` with `{ "code": "..." }`. The session becomes `aal2`.
5. Change the subject or the template of the code mail with `email.password.code.subject` and `email.password.code.template`; see [Password mails](../../email/08-password-mailer.md).

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant H as authn-http
  participant S as LocalEmailCodeService
  participant K as SecretStore
  participant M as PasswordMailer
  B->>H: POST /auth/code/request
  H->>S: requestCode(login, ctx)
  S-->>H: accepted
  H-->>B: 202
  Note over S: deferred lookup, then mail delivery
  S->>K: issue 6-digit code and 5 attempt tickets
  S->>M: send code mail
  B->>H: POST /auth/code/login
  H->>K: spend one ticket, redeem the code
  H-->>B: 200 + session cookie
```

- A request holds no code. The code is issued when the mail is delivered, from the queue or inline, and a new code replaces the older one.
- Each code works once and allows five verifies, right or wrong. Every verify spends the same six `SecretStore` redeems, so its time says nothing about the account.
- Login code requests count in the `reset` throttle flow under `code:<login>` keys, so a mailbox cannot be flooded. Second-factor codes count in the `mfa` flow with the wrong codes, and a right code clears the count. A code login counts in its own `login` account key and does not touch the password backoff.
- A code login is `aal1`, a single factor like a password.

See [Email codes](../15-email-codes.md) and [Code routes](../../authn-http/22-code-routes.md).

## Variations

- **Sign in from code.** `AuthnService.authenticate({ kind: 'email-code', login, code }, { now: new Date(), ip, purpose: 'login' })` verifies a code outside the routes, for example over a socket; see [Sign a user in from code](../../authn/recipes/01-sign-in-from-code.md).
- **Only the second factor.** List the step and leave `EmailCodeStrategy` out of `authn.strategies`; `POST /auth/code/login` then answers the login failure body.
- **Force it for admins.** `authn.mfa.policy.forceForRoles` forces the first listed step; see [Decide who must pass a second factor](../../authn/recipes/03-require-a-second-factor.md).
- **Turn it off for a user.** `EmailCodeMfaStep.disable(id)` removes the enrolment mark.

## Pitfalls

- **A `SecretStore` that cannot keep a chosen value** makes issuing a code throw `InvalidOperation`. `DbSecretStore` and `MemorySecretStore` keep it.
- **No `PasswordMailer`, no code.** The request is audited with reason `no_mailer` and nothing is sent.
- **The stored code is only a SHA-256 of 6 digits.** Its protection is the short lifetime, single use and five attempts; keep `authn.local.emailCode.ttlSeconds` short.
- **Without `password` in `authn.mfa.policy.methods`,** password logins stop asking for a second factor.

## See also

- [Email codes](../15-email-codes.md)
- [Code routes](../../authn-http/22-code-routes.md)
- [Address verification](../14-address-verification.md)
- [Add a second factor of your own](../../authn/recipes/04-add-a-second-factor.md)
