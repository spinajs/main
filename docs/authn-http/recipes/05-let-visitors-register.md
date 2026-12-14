# Let visitors register and verify their email address

Open `POST /auth/register` so a visitor creates an account with a login, an email address and a password, mail them a verification link, and refuse logins until the link is redeemed. The route gives the same answer for a new and a taken address, so nobody can use it to find out who has an account.

## When to use

- A public app where people sign themselves up.
- Accounts must prove that their email address reaches them before they can sign in.
- Sign-up must follow an app rule: company addresses only, reserved logins, a normalised login.

## What you need

- Packages: `@spinajs/authn-http` set up as in [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md), with [`@spinajs/users`](../../users/README.md) (the registrar) and [`@spinajs/authn-local`](../../authn-local/README.md) (the password policy and the verification mail).
- Mail delivery for authn mails ([Mail delivery](../../authn-local/13-mail-delivery.md)) and a `SecretStore` for the verify secrets ([`@spinajs/authn-orm`](../../authn-orm/README.md)).
- A page at `authn.local.verify.url` that redeems the link.

## Steps

1. Switch registration on and require a verified address. `users.registration.enabled` registers the `IdentityRegistrar`; until then `POST /auth/register` answers 404.

```ts
// config/authn.ts
export default {
  users: {
    registration: { enabled: true },
  },
  authn: {
    login: { requireVerifiedAddress: true },
    local: {
      verify: { url: 'https://app.example.com/verify', ttlSeconds: 86400 },
    },
  },
};
```

2. Build the sign-up form. Show the password rules from `GET /auth/password/policy`, then post the form. A 202 means "check your inbox", for a new address and for a taken one alike. A 400 names the field that is wrong; `password_rejected` lists the broken rules in `violations`.

```ts sample
const json = { 'Content-Type': 'application/json' };

export interface PasswordRules {
  minLength: number;
  maxLength: number;
  pattern?: string;
  description?: string;
}

export async function passwordRules(): Promise<PasswordRules> {
  return (await (await fetch('/auth/password/policy')).json()) as PasswordRules;
}

export type SignUp =
  | { readonly kind: 'check-inbox' }
  | { readonly kind: 'fix'; readonly error: string; readonly violations?: string[]; readonly field?: string }
  | { readonly kind: 'wait'; readonly seconds: number };

export async function signUp(login: string, email: string, password: string, confirmPassword: string): Promise<SignUp> {
  const res = await fetch('/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: json,
    body: JSON.stringify({ login, email, password, confirmPassword }),
  });
  if (res.status === 202) return { kind: 'check-inbox' };
  if (res.status === 429) return { kind: 'wait', seconds: Number(res.headers.get('Retry-After') ?? 60) };

  // invalid_login, invalid_email, invalid_password, password_mismatch, password_rejected, invalid_registration, action_refused
  const body = (await res.json()) as { error: string; violations?: string[]; field?: string };
  return { kind: 'fix', error: body.error, violations: body.violations, field: body.field };
}
```

3. Build the page at `authn.local.verify.url`. It reads the `token` query parameter and posts it to `POST /auth/verify` as `secret`. A 200 means the address is verified and the user can sign in; every refusal (wrong, used or expired link) is the same 400 `invalid_secret`.

```ts sample
export async function verifyFromLink(location: Location): Promise<'verified' | 'invalid' | 'throttled'> {
  const secret = new URLSearchParams(location.search).get('token');
  if (!secret) return 'invalid';
  const res = await fetch('/auth/verify', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret }),
  });
  if (res.status === 429) return 'throttled';
  return res.ok ? 'verified' : 'invalid';
}
```

4. Add your own sign-up rules as an `authn.registration` action hook. A `before` hook may change `login` and `email` (the password policy checks the new values again) or refuse with a code; the client gets 400 `{ error: 'action_refused', code }`.

```ts sample
import '@spinajs/authn-http';
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';

const RESERVED = new Set(['admin', 'root', 'support', 'billing']);

@Injectable(ActionHook)
export class SignUpRules extends ActionHook<'authn.registration'> {
  readonly actions: readonly ActionPattern[] = ['authn.registration'];

  public before(ctx: BeforeContext<'authn.registration'>): void {
    ctx.input.login = ctx.input.login.trim().toLowerCase();
    ctx.input.email = ctx.input.email.trim().toLowerCase();
    if (RESERVED.has(ctx.input.login)) ctx.refuse('login_reserved');
    if (ctx.input.email.endsWith('@mailinator.com')) ctx.refuse('disposable_address');
  }
}
```

## How it works

```mermaid
sequenceDiagram
  participant V as Visitor
  participant R as POST /auth/register
  participant U as IdentityRegistrar (users)
  participant M as RegistrationMailHook
  participant P as POST /auth/verify
  V->>R: { login, email, password }
  R->>R: field checks, register throttle, password policy, authn.registration before hooks
  R->>U: register()
  U-->>R: created, or exists (nothing written)
  R->>M: after hook
  M-->>V: verification mail, or account-exists mail
  R-->>V: 202 { status: "accepted" }
  V->>P: { secret } from the link
  P-->>V: 200 { Ok: true }, the address is verified
```

- The attempt counts in the `register` throttle, per address and per client address, before the password policy runs. A throttled one answers 429 with `Retry-After`.
- A taken address or login writes nothing, spends one password hash like a new account does, and gets the same 202. `RegistrationMailHook` then mails the owner that someone tried to register with the address (`authn.http.registration.notifyExisting`, on by default).
- A new account gets the verification mail. With `authn.login.requireVerifiedAddress`, its password login is refused until the link is redeemed; the routes themselves never sign anyone in.
- The CSRF origin guard checks the registration post like the login: a form on another site cannot register for a visitor.

Details: [Registration route](../22-registration-route.md), [Verification routes](../21-verification-routes.md), [Self-service registration in `@spinajs/users`](../../users/18-self-service-registration.md), [Address verification](../../authn-local/14-address-verification.md).

## Variations

- **Approve accounts by hand.** `users.registration.activate: false` leaves new accounts inactive until an administrator activates them; they get no verification mail until then.
- **Change or drop a mail.** Extend `RegistrationMailHook`, override `send(outcome, ctx)`, register yours with `@Injectable(ActionHook)` and `DI.unregister(RegistrationMailHook)` ([The registration mails](../22-registration-route.md#the-registration-mails)). `authn.http.registration.notifyExisting: false` only stops the account-exists mail.
- **Stop sign-up bots.** Turn on the `register` bot check and configure a verifier; a refused request answers 400 `bot_check_failed` before any throttle attempt ([Bot checks](../23-bot-checks.md)).
- **A new link for a signed-in user.** `POST /auth/verify/request` mails a fresh link to the caller's own address; it needs a session, so it serves accounts that can sign in without a verified address.
- **React after the account exists.** An `after` hook on `authn.registration` sees `{ status: 'created' | 'exists', id }`; act on `created` only.

## Pitfalls

- **Telling the visitor the address is taken.** Do not add that to your client or your hooks: a hook runs before the lookup and must not branch on it, and the 202 is the same on purpose.
- **Expecting `POST /auth/verify/request` to help a locked-out account.** With `requireVerifiedAddress`, an unverified account cannot sign in, so it cannot ask for a new link there. Set `authn.local.verify.ttlSeconds` long enough for people to find the mail.
- **No `authn.local.verify.url`.** The mail then shows the raw secret instead of a link.
- **Two welcome mails.** `@spinajs/users` also sends its `created` lifecycle mail; set `users.email.created.enabled` to `false` if the verification mail should be the only one ([Self-service registration](../../users/18-self-service-registration.md#important-behaviour)).
- **Throttling during tests.** Three registrations per address are free, then the waits grow from 60 s; use a new address per test or a test throttle.

## See also

- [Registration route](../22-registration-route.md)
- [Verification routes](../21-verification-routes.md)
- [Action hooks](../23-action-hooks.md)
- [Add a rule to a package action](../../hooks/recipes/01-add-a-rule-to-a-package-action.md)
