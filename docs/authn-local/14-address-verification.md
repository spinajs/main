# Address verification

`LocalAddressVerificationService`, this package's `AddressVerificationService`, can prove that an account's email address reaches its owner: it mails a single-use link, and redeeming the link marks the address verified. With `authn.login.requireVerifiedAddress`, the authn core then refuses logins of accounts whose address is not verified yet.

The flow uses the same pieces as reset and invite: a `SecretStore` for the secret, the [mail pipeline](13-mail-delivery.md) for the mail, and an `IdentityAddressVerifier` (from `@spinajs/authn`) that stores the result. [`@spinajs/users`](../users/README.md) ships `UserAddressVerifier`, which writes `users.EmailVerifiedAt`. [`@spinajs/authn-http`](../authn-http/21-verification-routes.md) serves the two routes.

## How it works

1. `requestVerification(id, ctx)` counts the attempt in the `reset` throttle flow under its own account key (`verify:<type>:<id>`), so it never uses up the reset request of the same account. A throttled request answers `{ status: 'throttled', retryAfterSeconds }`.
2. When the identity can verify (it exists, is not deleted or banned, and is active or invite-pending) and its address is not verified yet, it dispatches an `AuthnMailRequest` of purpose `verify`. Like every authn mail, the request holds no secret.
3. Either way it answers `{ status: 'accepted' }`. An address already verified gets no mail.
4. When the mail is delivered, `deliver()` issues a `SecretStore` secret of purpose `verify` with a lifetime of `authn.local.verify.ttlSeconds`. It mails it with `authn.local.verify.url`, from the `authn/verify.mjml` template of `@spinajs/email`.
5. `redeemVerification(secret, ctx)` counts the attempt on the IP key of the `reset` throttle flow. A throttled one answers `{ status: 'throttled', retryAfterSeconds }`. Then it reads the identity's address, redeems the secret once and calls `IdentityAddressVerifier.markVerified(id, ctx.now, address)`: `{ status: 'verified' }`. Every refusal answers `{ status: 'invalid' }`: a wrong, used or expired secret, a reset or invite secret, or an identity that can no longer verify or has no address.

The mailed secret is `base64url(JSON [type, id]).<raw secret>`. `POST /auth/verify` takes the secret alone, and a `SecretStore` redeems per identity, so the link carries its identity. The identity part is not secret. Only the SHA-256 of the raw part is stored.

An identity whose store does not track verification (`IdentityStatus.addressVerified` undefined) is never refused at login.

The `authn.address.verify.request` [action hooks](16-action-hooks.md) run after the throttle of step 1, around steps 2 and 3; a refusal answers `{ status: 'accepted' }` and mails nothing. The `authn.address.verify` hooks run after the throttle of step 5, before the secret is read; a refusal answers `{ status: 'invalid' }` and leaves the secret usable.

## Email change

An account can ask to move to another address. The address stays pending until its owner opens a link, so the account never holds an address nobody proved. `IdentityAddressChange` (from `@spinajs/authn`) keeps the pending address and applies it.

1. The application stores the pending address and calls `requestAddressChange(id, ctx)`. The request counts in the `reset` throttle flow under its own account key (`email-change:<type>:<id>`).
2. When the identity can verify and `IdentityAddressChange.pending(id)` names an address, it dispatches an `AuthnMailRequest` of purpose `email-change`. The request holds neither the secret nor the address. Nothing pending gets no mail and the same `{ status: 'accepted' }`.
3. `deliver()` reads the pending address again and mails the link there, from `authn/email-change.mjml`. A change that was cancelled meanwhile gets no mail. The secret has the purpose `email-change:<first 16 hex digits of the address's SHA-256>`, so a link mailed for one address never confirms another.
4. `redeemVerification(secret, ctx)` takes this secret too, and calls `IdentityAddressChange.confirm(id, address, ctx.now)`. It answers `verified` when the identity moved, and `invalid` for every refusal, for example an address another account took meanwhile.

The link uses `authn.local.verify.url` and `authn.local.verify.ttlSeconds`, so one page and `POST /auth/verify` serve both kinds. `redeemVerification` always redeems twice and reads the pending address once, so its time does not tell the kinds of secret apart.

Without an `IdentityAddressChange`, `requestAddressChange` throws `InvalidOperation`.

## Use it

Importing `@spinajs/authn-local` registers the service. Your code injects the contract:

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { AddressVerificationService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';
import '@spinajs/authn-local';

@Injectable()
export class Onboarding {
  @Autoinject(AddressVerificationService)
  protected Verification: AddressVerificationService;

  public async remind(id: IdentityRef): Promise<void> {
    const ctx: AuthnContext = { now: new Date(), purpose: 'request' };
    await this.Verification.requestVerification(id, ctx);
  }
}
```

To change a flow, extend `LocalAddressVerificationService` and register your class: `DI.register(MyVerification).as(AddressVerificationService)`.

### An application without address verification

With the service registered, [`@spinajs/authn-http`](../authn-http/21-verification-routes.md) serves its two routes, and a [registration](../authn-http/22-registration-route.md) asks for a verify mail. That also holds for an application with a `PasswordService` of its own that imports this package for its hasher or login strategy, or gets it through [`@spinajs/users`](../users/README.md). To have neither, unregister the service before the application boots:

```ts sample
import { DI } from '@spinajs/di';
import { LocalAddressVerificationService } from '@spinajs/authn-local';

DI.unregister(LocalAddressVerificationService);
```

The email change of `@spinajs/users` needs the service too: without it `requestEmailChange()` throws.

## Example

```ts
// config/authn.ts in your app
export default {
  authn: {
    login: { requireVerifiedAddress: true },
    local: {
      verify: { url: 'https://app.example.com/verify', ttlSeconds: 86400 },
    },
  },
};
```

The page at `authn.local.verify.url` reads the `token` query parameter and posts it as `{ secret }` to `POST /auth/verify`.

## Important behaviour

- `requireVerifiedAddress` applies to login methods only (`local`, OIDC): a token or a key is not a login. The refusal comes after the credentials are verified, so a wrong password still answers `invalid_credentials`. A correct password of an unverified account answers `unverified_address`.
- Redeeming an invite also marks the address verified in `@spinajs/users`, because the invite secret was mailed to it. An invitation handed out as a [link](06-reset-and-invite.md#important-behaviour) marks it too, although nobody proved the address: whoever hands the link out vouches for it.
- The mark belongs to one address. An `IdentityAddressVerifier` must write it only while the identity still has the `address` it is given, in one statement. Otherwise a change of the address during the redeem leaves the new address verified, although nobody proved it.
- A second verify secret voids the earlier one, as for every secret purpose.
- With neither an `IdentityAddressVerifier` nor an `IdentityAddressChange`, `redeemVerification` throws `InvalidOperation`. With only an `IdentityAddressChange` it confirms email changes and answers `invalid` to a verify secret.

## Audit events

| Type | Outcome | Reason | Fields | When |
| --- | --- | --- | --- | --- |
| `throttle.block` | `failure` | `throttled` | `identity`, `data: { flow: 'verify' }` | `requestVerification()` |
| `throttle.block` | `failure` | `throttled` | `data: { flow: 'verify' }` | `redeemVerification()` |
| `address.verify.request` | `failure` | `status` or `verified` | `identity` | `requestVerification()`: no mail |
| `address.verify.request` | `success` or `failure` | `no_mailer` on failure | `identity` | `requestVerification()` |
| `address.verify` | `failure` | `malformed`, `unknown_identity`, `status`, `secret` or `no_address` | `identity` when it exists | `redeemVerification()` |
| `address.verify` | `success` | | `identity` | `redeemVerification()` |
| `throttle.block` | `failure` | `throttled` | `identity`, `data: { flow: 'email-change' }` | `requestAddressChange()` |
| `address.verify.request` | `success` or `failure` | `status`, `no_pending` or `no_mailer` on failure | `identity`, `data: { via: 'email-change' }` | `requestAddressChange()` |
| `address.verify` | `success` or `failure` | `change_refused` on failure | `identity`, `data: { via: 'email-change' }` | `redeemVerification()` of an email-change secret |
| `address.verify.request` | `failure` | `hook:<code>` or `hook_error` | `identity` | `requestVerification()`: an action hook refused or failed |
| `address.verify` | `failure` | `hook:<code>` or `hook_error` | | `redeemVerification()`: an action hook refused or failed |

## Configuration

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `authn.local.verify.ttlSeconds` | integer >= 1 | `86400` | Lifetime of a verify or email-change secret and of its queued request. |
| `authn.local.verify.url` | string | `''` | The page that redeems the secret. Empty: the mail shows the secret instead of a link. Set it when you serve the routes. |
| `authn.login.requireVerifiedAddress` | boolean | `false` | Refuse logins of accounts whose address the `IdentityStore` reports unverified (`@spinajs/authn`). |
| `email.password.verify.subject` | string | `'Confirm your email address'` | Subject of the verify mail (`@spinajs/email`). |
| `email.password.verify.template` | `.mjml` path or `{ file, fs }` | `{ file: 'authn/verify.mjml', fs: 'email-builtin-templates' }` | Template of the verify mail (`@spinajs/email`). |
