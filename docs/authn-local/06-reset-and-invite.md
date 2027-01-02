# Reset and invite

A user who forgot their password asks for a reset link, then redeems the secret from the mail with a new password. An invited user sets their first password the same way. `LocalPasswordResetService`, this package's `PasswordResetService`, runs both through `requestReset()`, `redeemReset()`, `invite()` and `inviteLink()`. Secrets are single use, live in a `SecretStore`, and travel only in the mail; an administrator can also ask for an invitation as a link and pass it on, for an application without mail.

## How it works

### `requestReset(login, ctx)`

`POST /auth/password/reset-request` in [`@spinajs/authn-http`](../authn-http/12-password-routes.md) calls it.

1. A login that is empty or longer than 1024 characters answers `{ status: 'accepted' }` and does nothing else.

   `AuthnThrottle.attempt(keys, 'reset')` with an `account` key (`normalizeLogin(login)`) and an `ip` key (`ctx.ip`, an IPv6 address by its prefix, or `'unknown'`). Refused: `{ status: 'throttled', retryAfterSeconds }` and a `throttle.block` event.

   The `authn.password.reset.request` [action hooks](16-action-hooks.md) run around step 2. A refusal answers the same `{ status: 'accepted' }` and schedules nothing.
2. The rest is scheduled as deferred work (`TaskTracker` of `@spinajs/util`), after `setImmediate`.
3. It answers `{ status: 'accepted' }` at once, for a known and an unknown login alike.
4. Deferred: `IdentityStore.findByLogin(login)`. Unknown: audit `unknown_login`, stop.
5. Deferred: `IdentityStore.status(id)`. The identity must exist, not be deleted or banned, and be active or invite-pending. Otherwise: audit `status`, stop.
6. Deferred: with a `PasswordMailer` registered, an `AuthnMailRequest` (identity, purpose `reset`, lifetime, time) goes to the `AuthnMailDispatcher`. Without a mailer, a warning is logged and nothing is dispatched.
7. Deferred: a `password.reset.request` event.
8. When the request is delivered (a queue job, or inline after the answer): `IdentityStore.display(id)`, then `SecretStore.issue(id, 'reset', ttl)`, then `PasswordMailer.send(mail)` at once. See [Mail delivery](13-mail-delivery.md).

An error in the deferred work or in an inline delivery is logged by error name and never reaches the caller.

### `redeemReset(login, secret, newPassword, ctx)`

`POST /auth/password/reset` calls it.

1. `AuthnThrottle.attempt([ip key], 'reset')`: the IP key only, so a link redeemed right after its request is not refused by the account key.

   The `authn.password.reset.redeem` [action hooks](16-action-hooks.md) run around steps 2 to 9. A refusal answers `{ status: 'refused', code }` before the lookup, and the secret stays usable.

   When the process cannot end the sessions or tokens, it throws `InvalidOperation` here, for every login alike, and the secret stays usable. See [Sessions and tokens that cannot be ended](11-password-service.md#sessions-and-tokens-that-cannot-be-ended).
2. `IdentityStore.findByLogin(login)` and `IdentityStore.status()`. An unknown login is checked as a fresh random ref.
3. `LocalPasswordPolicy.check(newPassword)`, with the identifiers of an eligible account. A violation answers `{ status: 'rejected', violations }`, and the secret stays usable.
4. Two `SecretStore.redeem()` calls run on every path: purpose `reset`, then purpose `invite` while the identity is invite-pending. Where no real redeem is due, they run on random refs.
5. An unknown or ineligible identity, or no matching secret: `{ status: 'invalid' }`.
6. The new hash is written unconditionally.
7. `SessionIssuer.revokeAll(id, { includeImpersonations: true })` and, unless `authn.local.reset.revokeTokens` is `false`, `TokenService.revokeAllFor()`.
8. A `password.reset` event for purpose `reset`, and `invite.redeem` when the identity was invite-pending. `@spinajs/users` activates the account from the redeem's `after` hook ([`UserPasswordStateHook`](../users/07-identity-and-password-stores.md#the-password-state)), which reads the `id` of the `PasswordResetOutput`.
9. It answers `{ status: 'reset', purpose }`, where `purpose` is `'reset'` or `'invite'`.

```mermaid
sequenceDiagram
  participant U as User
  participant H as authn-http
  participant S as LocalPasswordResetService
  participant T as AuthnThrottle
  participant I as IdentityStore
  participant K as SecretStore
  participant M as PasswordMailer
  U->>H: POST /auth/password/reset-request {login}
  H->>S: requestReset(login, ctx)
  S->>T: attempt([account, ip], 'reset')
  S-->>H: accepted
  H-->>U: {Ok: true}
  Note over S: deferred work
  S->>I: findByLogin, status, display
  S->>K: issue(id, 'reset', ttl)
  S->>M: send({secret, url, ttlSeconds})
  M-->>U: mail with link
  U->>H: POST /auth/password/reset {login, secret, password}
  H->>S: redeemReset(login, secret, password, ctx)
  S->>T: attempt([ip], 'reset')
  S->>I: findByLogin, status
  S->>K: redeem(id, 'reset', secret)
  S->>K: redeem(id or random, 'invite', secret)
  S->>S: hash and store, revoke sessions and tokens
  S-->>H: reset
```

### `invite(id, ctx, { actor? })`

An admin action: it is not throttled and does not check the identity's status. The `authn.password.invite` [action hooks](16-action-hooks.md) run around the steps below; a refusal dispatches no mail and is rethrown as the `ActionRefused` or `ActionHookFailed`.

1. With a `PasswordMailer`: an `AuthnMailRequest` of purpose `invite` goes to the `AuthnMailDispatcher`. `invite()` returns without waiting for the mail; the secret is issued (`SecretStore.issue(id, 'invite', authn.local.invite.ttlSeconds)`) and sent when the request is delivered.
2. A `password.reset.request` event with `data: { purpose: 'invite' }`: success, or failure `no_mailer`.

The invite secret redeems through `redeemReset()` only while `IdentityStatus.invitePending` is `true`. `@spinajs/users` marks the identity invite-pending and calls `invite()` when it creates an account without a password.

### `inviteLink(id, ctx, { actor?, mail? })`

The invitation as a link, for the caller to pass on: `{ url, expiresAt, mailed }` (`InviteLink`). Also an admin action without a throttle, so the caller checks who may ask.

1. `authn.local.reset.url` must be an absolute URL. Otherwise it throws `InvalidOperation` naming the key, and a link handed out before still works. `PasswordResetService.assertInviteLinkUrl()` throws the same error, for code that writes something before it asks for the link; `create()` of `@spinajs/users` calls it.
2. The identity must wait for its invitation: exist, not be deleted or banned, and be invite-pending. Otherwise it throws `InvalidArgument` with one message for every reason, and audits `status`.
3. The `authn.password.invite` [action hooks](16-action-hooks.md) run around the steps below, as for `invite()`. They never see the link.
4. `SecretStore.issue(id, 'invite', authn.local.invite.ttlSeconds)`. This voids every earlier invite secret, mailed or handed out: only the last link works. An invitation mail that is delivered afterwards voids this link the same way, also when the sending fails: an `AuthnMailJob` still in the queue, or its retry. So do not call `invite()` for the same account before; `create(..., { inviteLink: true })` of `@spinajs/users` asks for no mail.
5. The link is `authn.local.reset.url` with the query parameters `token` and `email`, the same as in the mail. Redeeming it [marks the address verified](#important-behaviour), as a mailed one does.
6. With `mail: true` the same link is mailed through the `PasswordMailer` in the call. It does not go through the `AuthnMailDispatcher`, because a queued job may not hold a secret. Without a mailer, or when the mail fails, `mailed` is `false` and a warning is logged; the link works all the same.
7. A `password.reset.request` event with `data: { purpose: 'invite', via: 'link', mailed }` and the actor, never the link.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.local.reset.ttlSeconds` | `integer` | `3600` | `>= 1` | Lifetime of a reset secret. |
| `authn.local.reset.url` | `string` | `''` | a URL | The page that redeems the secret; the links are built from it. |
| `authn.local.reset.revokeTokens` | `true \| false` | `true` | `true`, `false` | A reset also revokes every API and agent token. Only an explicit `false` keeps them. |
| `authn.local.invite.ttlSeconds` | `integer` | `900` | `>= 1` | Lifetime of an invite secret, mailed or handed out as a link. |

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      reset: { url: 'https://app.acme.com/reset-password', ttlSeconds: 1800 },
      invite: { ttlSeconds: 86400 },
    },
  },
};
```

The `reset` throttle is `authn.throttle.reset` in the [authn core](../authn/README.md). Its defaults allow one free request per account, then a delay from 60 s up to one hour, and five per IP, then 10 s up to 15 minutes.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Secret store | `SecretStore`, optional `@Autoinject` of `LocalPasswordResetService`, whose reset and invite throw `InvalidOperation` without it | `DbSecretStore` from [`@spinajs/authn-orm`](../authn-orm/02-secret-store.md) | your `SecretStore` | `DI.register(MyStore).as(SecretStore)`. `redeem()` must be constant time and single use. |
| Mailer | `PasswordMailer`, optional `@Autoinject` of `AuthnMailDelivery` | `EmailPasswordMailer`, registered by `@spinajs/users` | your `PasswordMailer` | See [Password mailer](07-password-mailer.md). |
| Mail dispatcher | `AuthnMailDispatcher`, named by `authn.local.mail.delivery` | `QueueAuthnMailDispatcher` with `@spinajs/users`, else `InlineAuthnMailDispatcher` | your own | See [Mail delivery](13-mail-delivery.md). |
| Resets and invites | `PasswordResetService` (`@spinajs/authn/contracts`), singleton, `@Injectable(PasswordResetService)` on import | `LocalPasswordResetService` | your `PasswordResetService` | See [Password services](11-password-service.md#services-and-extension-points). |

## Important behaviour

- **No account enumeration (A11, SR-04).** `requestReset()` answers `accepted` before any lookup, with the same timing for every login. `redeemReset()` answers `invalid` for every refusal: unknown login, ineligible account, wrong, expired, used or other-purpose secret. The reason goes to audit only.
- **Equal redeem work (A02).** Every redeem path runs exactly two `SecretStore.redeem()` calls, so the timing does not tell a pending invite from a missing login.
- **The secret exists only in the mail (SR-09), with one exception.** It is issued when the mail is delivered, right before `send()`, never returned to the caller, never put in a queued job, an event or a log line. Without a mailer no secret is issued. The exception is `inviteLink()`: its answer holds the link, once. The event, the hooks and the log never do.
- **An invitation link is a credential.** Whoever holds it can set the password of the account. A route that answers it sends `Cache-Control: no-store` and logs no body.
- **Handing out a link vouches for the address.** With `@spinajs/users`, redeeming an invitation marks the address of the account verified. A mailed invitation proves the address; a link passed on by hand does not, and the address is marked all the same. From then on these trust it: `authn.login.requireVerifiedAddress`, the [email code login and the email code second factor](15-email-codes.md). With a mistyped address, login codes go to a stranger's mailbox, so check the address before you hand out the link. It works this way because on an installation without mail and with `requireVerifiedAddress`, the invited person could otherwise never log in.
- **A new request replaces the older secret.** `SecretStore.issue()` voids earlier secrets of the same purpose for that identity.
- **A policy violation does not spend the secret.** The policy runs before the redeem. The login is resolved first, so the similarity rule also compares the new password with what the store shows for an eligible account; an unknown or ineligible login is checked against the typed login only.
- **A reset ends everything.** Every session, including those where the user is the impersonator, and, by default, every token.
- **A reset secret also completes a pending invite.** The redeem publishes `invite.redeem` with `data: { via: 'reset' }`, so an invite that expired can be finished with a reset link.
- **Calls without an IP share one bucket.** `ctx.ip` missing means the key `ip: unknown`, so one such caller can throttle every other. authn-http passes the IP from the trusted proxy chain; set `http.trustProxy` behind a proxy.
- **No mailer error reaches the caller.** The mail is delivered after the flow answered: inline, an error is logged by name; queued, the job fails and the queue retries it with a fresh secret. A dispatch error (the queue refused the job) reaches the caller of `invite()`.

## Best practices

- Set `authn.local.reset.url` to an absolute URL. With `''`, the mail has no link, and the template of `EmailPasswordMailer` shows the bare code.
- Keep the invite lifetime short unless your users need days to accept; the secret is a password-setting credential.
- Raise `authn.local.invite.ttlSeconds` when links are passed on by hand. The default of 900 seconds is often over before the person opens the message; a day (`86400`) is a common choice.
- Call `AuthnMailRequests.drain()` in tests and at the end of a command, so the deferred reset work and the dispatched mails finish. At a shutdown `DI.dispose()` waits for them.

## Patterns and antipatterns

```ts
// Don't: telling the user whether the account exists undoes the equal answer of requestReset().
const id = await identities.findByLogin(login);
if (!id) return { error: 'No account with this email' };
await resets.requestReset(login, ctx);

// Do: always show the same message.
await resets.requestReset(login, ctx);
return { message: 'If the account exists, a reset link is on its way.' };
```

## Examples

### Re-send an invite from an admin screen

```ts sample
import { DI } from '@spinajs/di';
import { PasswordResetService } from '@spinajs/authn';
import type { IdentityRef, PrincipalRef } from '@spinajs/authn';

/** Mails a fresh invite link; the previous invite secret of this user stops working. */
export async function resendInvite(user: IdentityRef, admin: PrincipalRef, ip?: string): Promise<void> {
  const resets = await DI.resolve(PasswordResetService);
  await resets.invite(user, { now: new Date(), purpose: 'request', ...(ip ? { ip } : {}) }, { actor: admin });
}
```

### Hand out an invite link without mail

```ts sample
import { DI } from '@spinajs/di';
import { PasswordResetService } from '@spinajs/authn';
import type { IdentityRef, InviteLink, PrincipalRef } from '@spinajs/authn';

/** For the administrator to pass on. Show it once: do not store or log it. */
export async function inviteLinkFor(user: IdentityRef, admin: PrincipalRef): Promise<InviteLink> {
  const resets = await DI.resolve(PasswordResetService);
  return resets.inviteLink(user, { now: new Date(), purpose: 'request' }, { actor: admin });
}
```

## Related

- [Password mailer](07-password-mailer.md): what the mail receives and must never do with the secret.
- [Audit events](12-audit-events.md): `password.reset.request`, `password.reset`, `invite.redeem` and their reasons.
- [`@spinajs/authn-orm`](../authn-orm/02-secret-store.md): `DbSecretStore` and the `authn_secret` table.
- [`@spinajs/authn-http`](../authn-http/12-password-routes.md): the reset routes and their answers.
- [`@spinajs/users`](../users/05-lifecycle-mails.md): invites on account creation and the default mailer.
