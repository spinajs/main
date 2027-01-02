# User actions

Functions that change account state: create, activate, deactivate, ban, unban, delete, restore, expire a password. Each one runs its [action hooks](04-action-hooks.md), writes the row, ends sessions and tokens where the account may no longer act and emits its [event](06-user-events.md); `UserLifecycleMailHook` then sends its [mail](05-lifecycle-mails.md). Call these instead of writing `User` fields yourself.

Every action that takes `identifier` accepts a numeric id, a UUID, an email, a login, or a `User` instance.

## How it works

### `create(data, roles?, actor = SYSTEM, opts?)`

1. Validates `data.Email` (trimmed, an email, at most 64 characters) and `data.Login` (trimmed, at most 32 characters, not a [reserved login](01-user-model.md#reserved-keys-logins-and-markers)). Failures throw `InvalidArgument`.
2. Picks the roles: `roleList(roles)`; when that is empty, `authz.rbac.defaultRoles` (see [Default roles](12-default-roles.md)).
3. Resolves `PasswordService` (authn-local's `LocalPasswordService` by default). None registered throws `InvalidOption`. Without `data.Password` the same holds for `PasswordResetService` (`LocalPasswordResetService`). With `{ inviteLink: true }` as the fourth argument, `data.Password` beside it throws `InvalidArgument`, and an `authn.local.reset.url` that is not an absolute URL throws authn-local's `InvalidOperation`, which names the key.
4. With `data.Password`, runs `PasswordService.check()`. A failed policy throws `InvalidArgument('Password does not meet requirements', 'password', 'E_PASSWORD_DOES_NOT_MEET_REQUIREMENTS')`.
5. `assertNoProtectedMetadata(data.Metadata)` and `assertUserUnique(login, email)`.
6. Generates the UUID and dry-runs the role grants through `AuthzAdmin` (validated and guarded, then rolled back). A role `AuthzAdmin` refuses (`unknown_role`, `not_assignable`, `wrong_scope_type`) throws `InvalidArgument` on field `roles`; any other refusal throws the `AuthzAdminFailure`.
7. Runs the `users.create` [action hooks](04-action-hooks.md) on the unsaved user of the registered model (`userModel()`, see [Custom user model](02-custom-user-model.md)), `{ ..., Password: NO_PASSWORD, IsActive: false, RegisteredAt: now }`. A refusal throws `ActionRefused` and nothing is written. Values a hook changed are checked again: for `data` and `user`, step 1 and `assertNoProtectedMetadata`, plus step 4 and `assertUserUnique` when the email or login changed; for `roles`, steps 2 and 6.
8. Inserts the row (with the columns a hook set; `Uuid`, the password marker, `PasswordSetAt` and `DeletedAt` stay `create()`'s).
9. With a password: `PasswordService.set(user:<Uuid>, password, ctx, { actor })`. Without one: stores `user:invite:pending = true`.
10. Grants the roles at GLOBAL through `AuthzAdmin`, as `actor`.
11. If step 9 or 10 fails, the row and its metadata are hard-deleted and the error is rethrown. The deletes go through `UserMetadataBase` and the class the row was inserted with, so query middlewares and write observers of those models see them. A failed delete is logged as an error. A delete that removes no row (a middleware narrowed it) is logged as a warning naming the account's `Id` and `Uuid`. Either way the original error is rethrown.
12. Writes `data.Metadata` (as a hook left it) without the `users.metadata.set` hooks: the keys were checked with the create input. Emits `UserCreated` (with the granted roles).
13. Without a password: `PasswordResetService.invite()` sends the invite through authn-local's `PasswordMailer`. With `{ inviteLink: true }`, `PasswordResetService.inviteLink()` makes a link instead and nothing is mailed.
14. If step 12 or 13 fails, the account stays. It throws `UserCreatedIncomplete` with `data: { user: <Uuid>, resendInvite, error: <error class> }`.
15. The `after` hooks run: with a password, `UserLifecycleMailHook` sends the `created` mail. A failing `after` hook is logged.
16. Resolves `{ User }`, and `Invite` with the link when it was asked for. It never returns a password.

### The other actions

Each of these runs its own checks, then its [action hook](04-action-hooks.md) (`users.activate`, `users.deactivate`, `users.ban`, `users.unban`, `users.delete`, `users.restore`, `users.password.expire`, `users.update`, `users.email.change`), then the steps below. A refusal throws `ActionRefused` before any step.

| Action | Steps | Event, mail |
| --- | --- | --- |
| `activate(identifier)` | Drop `user:invite:pending`; on an inactive account `IsActive = true` | `UserChanged`, `UserActivated`; mail `activated`. On an already active account only the marker goes: no hook, no event, no mail |
| `deactivate(identifier, actor = SYSTEM)` | Drop `user:invite:pending`, write `IsActive = false` unconditionally, `revokeUserSessions`, `revokeUserTokens` | `UserChanged`, `UserDeactivated`; mail `deactivated` |
| `ban(identifier, reason = 'NO_REASON', duration = 86400, actor = SYSTEM)` | Refuse with `UserIsBanned` when `IsBanned`; write the four `user:ban:*` keys (duration in seconds, both values as a hook left them); revoke sessions and tokens | `UserMetadataChange`, `UserBanned`; mail `banned` |
| `unban(identifier)` | Refuse with `UserIsBanned` when `user:ban:is_banned` is not set; delete the four `user:ban:*` keys | `UserUnbanned`; mail `unbanned` |
| `deleteUser(identifier, actor = SYSTEM)` | Soft delete (`destroy()`), revoke sessions and tokens | `UserDeleted`; mail `deleted` |
| `restoreUser(identifier, actor = SYSTEM)` | Finds the user among the deleted ones too; refuse with `InvalidArgument` when `DeletedAt` is not set; clear `DeletedAt`. `IsActive` stays as it was, and the sessions and tokens the deletion ended stay ended | `UserChanged`, `UserRestored`; mail `restored` |
| `expirePassword(identifier, actor = SYSTEM)` | `PasswordService.expire(user:<Uuid>, { cause: 'admin', actor })`: stores `'!expired'`, ends authn sessions and, under `authn.local.reset.revokeTokens`, API tokens. The account stays active. | `UserPasswordExpired` (through [`QueueAuthnEventListener`](08-authn-event-sinks.md)); mail `passwordExpired` |
| `notifyPasswordWillExpire(identifier, expiresAt?)` | Nothing changes | mail `passwordWillExpire` with `ExpiresAt` in the model |
| `updateUser(user, data?)` | `user.update(data)`; a `Login` or `Email` a hook changed must be free. A new `Email` first voids the verify, reset and invite links and the email code mailed to the old address, and clears `EmailVerifiedAt` unless `data` sets it | `UserChanged`; mail `emailChanged` to the old address when `Email` changed |
| `requestEmailChange(identifier, email, actor = SYSTEM)` | Keeps `email` in `user:email:pending` and calls `AddressVerificationService.requestAddressChange()`, which mails a link there. `Email` changes when the link is redeemed. Answers `{ status: 'pending', email }` or `{ status: 'throttled', retryAfterSeconds }` | mail `emailChangeRequested` to the current address |

`actor` of `deactivate`, `ban`, `deleteUser` and `restoreUser` is who runs the action, and its hooks see it as an `ActorView`. users-http's admin routes pass the caller, so its `AccountDisableHook` applies the account guard. The CLI, and any caller that names no actor, runs as SYSTEM, which that hook does not judge.

`revokeUserSessions(user)` calls `SessionIssuer.revokeAll(user:<Uuid>, { includeImpersonations: true })` and `revokeUserTokens(user)` calls `TokenService.revokeAllFor(user:<Uuid>, ...)`, each only when the service is registered. Both accept a `User` or a numeric id (soft-deleted rows included) and let errors propagate.

## Helper API

| Function | Meaning |
| --- | --- |
| `getUser(identifier)` | The user through `userModel()`, `Metadata` populated; a `User` instance is returned as is. Rejects when not found. |
| `loadUserAsSystem(uuid, reason, opts?)` | The user `uuid` through `userModel()`, read as SYSTEM with `reason`, so a scoped model cannot hide the row; `undefined` when there is none, also for a text that is no uuid. `Metadata` populated unless `opts.metadata` is `false`; soft-deleted users only with `opts.withDeleted`. It checks nothing about the caller. |
| `runAsSystem(reason, fn)` | Runs `fn` as SYSTEM in the root authz domain: `AuthzService.runAs(SYSTEM, reason, fn)`. |
| `userRef(uuid)` | The authz subject of the user `uuid`: `{ type: 'user', id: uuid }`. Always the Uuid, never the numeric `Id`. |
| `isUserUuid(id)` | Whether `id` is exactly a v4 uuid in lower case, not trimmed: an id `loadUserAsSystem()` can match. |
| `getUsersByRole(roles)` | Users holding any of the roles as a live GLOBAL assignment (`AssignmentStore.holders`); subject sets not expanded, soft-deleted users excluded. Throws `AuthzConfigError` when no `AssignmentStore` is registered. |
| `globalRoleHoldersQuery(driver, roles)` | A subquery of the uuids of the users holding any of the roles as a live GLOBAL assignment, for `whereIn('Uuid', ...)` or `whereNotIn('Uuid', ...)` inside a query. On a query of the user model use the scopes `whereGlobalRole()` and `whereNotGlobalRole()`, which build it for you. It reads `authz_assignment` on `driver`, so assignments kept on another connection are missed; `getUsersByRole()` asks the store instead. |
| `setUserMeta(user, key, value)` / `setUserMeta(user, [{ key, value }])` | Runs `users.metadata.set`, writes metadata, refuses reserved keys and globs (also those a hook adds), emits `UserMetadataChange`. `Metadata` must be populated. |
| `getUserMeta(user, key)` | The value; throws `MetadataNotPopulated` or `MetadataNotFound`. |
| `sendUserEmail(user, template, model?, to?)` | Queues a lifecycle mail to the user's `Email`, or to `to`; see [Lifecycle mails](05-lifecycle-mails.md). |
| `voidMailedSecrets(user)` | Makes every link and code mailed to the account (verify, reset, invite, email code) useless. `updateUser()` calls it when `Email` changes; call it after the write when your code puts an `Email` back without `updateUser()`. |
| `userView(user)` | The user's columns as plain data, the password hash left out, Luxon dates as `Date`s: what hooks get. |
| `actorView(principal)` | The principal's `type`, `id`, `authenticated`, `source` and `attributes`, without its `identity`: the `actor` hooks get. |
| `roleList(role?)` | One name or a list, trimmed, blanks dropped, de-duplicated, order kept. |
| `rootAuthzAdmin()` | The `AuthzAdmin` of the root container's `AuthzService`, the one `create()` grants roles through. |
| `assertNoProtectedMetadata(metadata?)` | Throws `InvalidArgument` for a reserved key or a key containing `*` or `?`. |
| `assertUserUnique(login?, email?, exceptUserId?)` | Throws `UserAlreadyExists` with `data.fields` (`['Login']`, `['Email']` or both) when another account, soft-deleted ones included, holds the value in any case or width variant. Also refuses reserved logins. |
| `assertLoginNotReserved(login)` | Throws `InvalidArgument` on field `login` for a `__name__` login. |

### Types

| Type | Shape |
| --- | --- |
| `ICreateUserData` | `Email`, `Login`, `Password?` (plain text; omit to invite), `Id?` (explicit id, for migrations), `Metadata?` |
| `ICreateUserOptions` | `inviteLink?`: answer the invitation as a link instead of having it mailed, for an application without mail |
| `ICreateUserResult` | `{ User: User, Invite?: InviteLink }`; `InviteLink` is `{ url, expiresAt, mailed }` of [`inviteLink()`](../authn-local/06-reset-and-invite.md) |

## Exceptions

All extend `RbacException` (`data` carries a transport-agnostic payload).

| Exception | Thrown when |
| --- | --- |
| `AuthenticationException` | Base of the login failures below. |
| `InvalidCredentials` | Login failed for a reason other than ban or inactivity (used in `UserLoginFailed`). |
| `UserIsBanned` | Banning a banned user, unbanning one that is not banned, building a principal of a banned user. |
| `UserNotActive` | Building a principal of an inactive user. |
| `UserAlreadyExists` | `assertUserUnique()`; `data.fields` names the clashing fields. |
| `UserCreatedIncomplete` | `create()` failed after the grants, in its own steps; `data: { user, resendInvite, error }`. A failing `after` hook is not one. |
| `ActionRefused` (`@spinajs/hooks`) | A `before` hook refused the action; `action`, `code`. |
| `ActionHookFailed` (`@spinajs/hooks`) | A `before` hook threw, timed out or could not be resolved, or the run passed `hooks.maxDepth`; `action`, `code` (`hook_error`), `hook`, `reason` (`'error'`, `'timeout'`, `'depth'`). |
| `MetadataNotPopulated` | Metadata read or written before `populate('Metadata')`. |
| `MetadataNotFound` | `getUserMeta()` for a missing key. |
| `EmailTemplateNotConfigured` | `sendUserEmail()` of a missing `users.email.<template>`. `UserLifecycleMailHook` logs it; the action succeeds. |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.rbac.defaultRoles` | `string[]` | unset (no roles) | assignable role names | Roles `create()` grants when it is given none. |
| `users.email.*` | object | see [Lifecycle mails](05-lifecycle-mails.md) | | The mail each action sends. |

## Services and extension points

The actions are plain functions; they extend through the services they resolve.

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Password handling | `PasswordService` (`@spinajs/authn/contracts`), resolved per call | authn-local's `LocalPasswordService` | your `PasswordService` | `DI.register(MyPasswordService).as(PasswordService)` after importing users; last registration wins. |
| Invitations | `PasswordResetService` (`@spinajs/authn/contracts`), resolved per call | authn-local's `LocalPasswordResetService` | your `PasswordResetService` | `DI.register(MyPasswordResets).as(PasswordResetService)`, in the same place. |
| Role grants | `AuthzService.admin()` of the root domain | authz's `DefaultAuthzAdmin` | | Configure through authz; pass the calling principal as `actor` so its guard runs. |
| Session revocation | `SessionIssuer`, resolved when registered | authn-session's issuer | none: no sessions to end | Register a `SessionIssuer`. |
| Token revocation | `TokenService`, resolved when registered | authn-token's service | none: no tokens to end | Register a `TokenService`. |
| Model class | `RBAC_USER_MODEL` | `User` | your subclass | See [Custom user model](02-custom-user-model.md). |
| Action hooks | `ActionHook` list, read when `Hooks` resolves | `UserLifecycleMailHook`, `UserPasswordStateHook` | your hooks | See [Action hooks](04-action-hooks.md). |

### Compose your own action

Build an action from the exported pieces so it keeps the events, mails and revocations of the shipped ones. This one suspends an account for fraud review: ban plus deactivate in one call.

```ts sample
import { ban, deactivate, getUser, revokeUserSessions, revokeUserTokens } from '@spinajs/users';
import type { User } from '@spinajs/users';

export async function suspendForFraudReview(identifier: string, caseId: string): Promise<User> {
  const user = await getUser(identifier);

  try {
    await ban(user, `fraud review ${caseId}`, 14 * 24 * 60 * 60);
    return await deactivate(user);
  } catch (err) {
    // The ban or deactivation is stored before revocation runs; finish it so no session survives.
    await revokeUserSessions(user);
    await revokeUserTokens(user);
    throw err;
  }
}
```

## Important behaviour

- `create()` makes the account **inactive** (`IsActive = false`), with or without a password. Activate it with `activate()`, a `users.create` [hook](04-action-hooks.md#activate-accounts-from-a-trusted-domain), or the invite redeem (which activates invite-pending accounts, see [the password state](07-identity-and-password-stores.md#the-password-state)).
- `create()` sends no users mail for an invited account; authn-local mails the invite, by default from [a queued request that holds no secret](../authn-local/13-mail-delivery.md).
- `Invite.url` is a credential: whoever holds it sets the password of the account. `create()` puts it in its result only; the `users.create` hooks, the events and `UserCreatedIncomplete` never hold it. Show it once, and do not log or store it.
- `{ inviteLink: true }` asks for no mail, so no queued mail can void the link later. It needs [`authn.local.reset.url`](../authn-local/06-reset-and-invite.md#configuration); without it `create()` refuses before it writes anything. An installation without mail also needs `authn.local.mail.delivery: 'InlineAuthnMailDispatcher'`, see [the example](#invite-a-new-employee-without-mail).
- Whoever passes the link on vouches for the address: redeeming it [marks the address verified](../authn-local/06-reset-and-invite.md#important-behaviour), as for a mailed invitation, although nobody proved it. The link works for `authn.local.invite.ttlSeconds`, 900 seconds by default; raise it when links are passed on by hand.
- `create()` as `SYSTEM` skips `AuthzAdmin`'s guard. A caller acting for a user must pass that user's principal as `actor`, or it can grant roles above its own.
- A revocation failure in `ban`, `deactivate` or `deleteUser` throws **after** the state change is stored. Call `revokeUserSessions` and `revokeUserTokens` again to finish.
- `activate()` on an already active account only drops `user:invite:pending`: no event, no mail.
- `ban()` refuses a banned user only while the ban runs; an expired ban can be replaced. `unban()` refuses when the flag is absent, even if an old ban expired.
- `updateUser()` with a new `Email` leaves the account with an unproven address: `EmailVerifiedAt` is `null`, also when you assigned `user.Email` before the call. Set `EmailVerifiedAt` in the same `data` only when you know the owner proved the new address. Otherwise call `AddressVerificationService.requestVerification()` to have it proven; `PATCH /users/:uuid` of users-http does that for you.
- Change `Email` only with `updateUser()`. An `Email` you assign on the model and write through another action, for example `activate(user)`, or with `user.update()` skips all of this: the old links stay open, the verified mark stays and the old address is not told.
- `requestEmailChange()` answers `pending` for an address another account holds too. No link goes out, and the holder gets authn-local's `account-exists` mail. Do not tell the caller more than "we mailed a link if the address can be used".
- `requestEmailChange()` throws `InvalidArgument` for the current address and for a string that is no address, and `InvalidOption` when no `AddressVerificationService` is registered. A throttled request keeps the address that was pending before.
- A pending change ends when the password is set or reset, when an administrator expires it, and on `ban()`, `deactivate()`, `deleteUser()` or a direct change of `Email`. Its link then answers as an expired one.
- After you fix the address of an invited account, call `PasswordResetService.invite()` again: the link mailed to the old address is void.
- `deleteUser()` is a soft delete. The login and email stay taken: `assertUserUnique()` counts soft-deleted rows.
- `revokeUserTokens()` names the ambient principal as the audit actor; an unattended or anonymous caller is named as nobody.

## Best practices

- Pass `actor` to `create()` and `expirePassword()` from HTTP and CLI callers that act for someone.
- Handle `UserCreatedIncomplete` by reading `data.resendInvite`: when `true`, call `PasswordResetService.invite()`, or `inviteLink()` without mail, for `data.user`.
- Use `setUserMeta()` for application metadata; it refuses keys that would hand out an account.
- Schedule `notifyPasswordWillExpire()` ahead of authn-local's expiration job; it changes nothing by itself.

## Patterns and antipatterns

```ts
// Don't: writing the ban keys directly skips the event, the mail and the session revocation
user.Metadata['user:ban:is_banned'] = true;
await user.Metadata.update();

// Do
await ban(user, 'abusive messages', 7 * 24 * 60 * 60);
```

```ts
// Don't: an HTTP handler creating users as SYSTEM lets any caller grant any role
await create({ Email, Login }, req.body.roles);

// Do: the caller's principal goes to AuthzAdmin's guard
await create({ Email, Login }, req.body.roles, callerPrincipal);
```

## Examples

### Invite a new employee

```ts sample
import { UserCreatedIncomplete, create } from '@spinajs/users';
import type { Principal } from '@spinajs/authz';

export async function inviteEmployee(email: string, login: string, invitedBy: Principal): Promise<string> {
  try {
    // No password: the account is marked invite-pending and PasswordResetService.invite() mails the link.
    const { User: user } = await create({ Email: email, Login: login, Metadata: { 'hr:department': 'sales' } }, ['user'], invitedBy);
    return user.Uuid;
  } catch (err) {
    if (err instanceof UserCreatedIncomplete && err.data.resendInvite) {
      // The account exists; retry only the invite later for err.data.user.
      return err.data.user;
    }
    throw err;
  }
}
```

### Invite a new employee without mail

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      // The page that redeems the link; an absolute URL.
      reset: { url: 'https://app.acme.com/reset-password' },
      // A day, because a person passes the link on. The default is 900 seconds.
      invite: { ttlSeconds: 86400 },
      mail: { delivery: 'InlineAuthnMailDispatcher' },
    },
  },
};
```

`mail.delivery` is needed although this call mails nothing. With this package the default is the queue, and the queue connection that authn-local ships drops every mail. Outside development and test the `PasswordService` [refuses to start with it](../authn-local/13-mail-delivery.md#who-registers-the-dispatcher), so `create()` throws `InvalidOption` and writes nothing. An application whose `authn-mail` connection delivers leaves the setting out.

```ts sample
import { create } from '@spinajs/users';
import type { Principal } from '@spinajs/authz';

/** The link for the administrator to pass on. It cannot be read again. */
export async function inviteByLink(email: string, login: string, invitedBy: Principal): Promise<{ uuid: string; link: string; expiresAt: Date }> {
  const { User: user, Invite: invite } = await create({ Email: email, Login: login }, ['user'], invitedBy, { inviteLink: true });
  if (!invite) {
    throw new Error('no invitation link');
  }
  return { uuid: user.Uuid, link: invite.url, expiresAt: invite.expiresAt };
}
```

### Rename a user with the same uniqueness rule as `create()`

```ts sample
import { assertUserUnique, getUser, updateUser } from '@spinajs/users';

export async function renameUser(uuid: string, login: string): Promise<void> {
  const user = await getUser(uuid);

  await assertUserUnique(login, undefined, user.Id);
  await updateUser(user, { Login: login });
}
```

## Related

- [Action hooks](04-action-hooks.md): refuse an action, change its mutable inputs, observe it.
- [Lifecycle mails](05-lifecycle-mails.md): what each action sends.
- [User events](06-user-events.md): what each action emits.
- [Default roles](12-default-roles.md): the roles `create()` grants by default.
- [`@spinajs/authn`](../authn/README.md): `PasswordService`, `PasswordResetService`, `SessionIssuer`, `TokenService`.
