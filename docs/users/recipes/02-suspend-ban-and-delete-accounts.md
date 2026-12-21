# Suspend, ban and delete accounts

Take an account out of use with one call: `ban()` for a timed suspension with a reason, `deactivate()` to switch it off until further notice, `deleteUser()` to close it. Each one also ends the account's sessions and API tokens, removes its stored provider tokens, emits its event and mails the owner.

## When to use

- A moderator suspends an abusive user for a week.
- An offboarding flow switches off a leaving employee's account.
- A user closes their account, or support closes it for them.

## What you need

- Packages: `@spinajs/users`
- `@spinajs/authn-session` and `@spinajs/authn-token` when you use sessions and API tokens; the actions end them through `SessionIssuer` and `TokenService` when those are registered. Stored OAuth provider tokens go the same way through `ProviderTokenStore`.
- The calling principal when a person runs the action, so hooks such as users-http's [account guard](../../users-http/08-account-guard.md) can judge them.

## Steps

1. Pick the action:

| Action | Effect | Undo |
| --- | --- | --- |
| `ban(user, reason, seconds, actor)` | Ban metadata with reason and duration; `IsBanned` is `true` until it runs out | `unban(user)`, or let it expire |
| `deactivate(user, actor)` | `IsActive = false` | `activate(user)` |
| `deleteUser(user, actor)` | Soft delete (`DeletedAt`) | users-http's `PATCH /users/:uuid/restore` |

2. Call it with any identifier (UUID, email, login, numeric id or a `User`) and the acting principal.
3. Read the state back with `getUser()`: it populates `Metadata`, which `IsBanned` reads.
4. When an action throws after its state was stored (a revocation failed), finish the revocation yourself.

```ts sample
import type { Principal } from '@spinajs/authz';
import { USER_COMMON_METADATA, UserIsBanned, ban, deactivate, deleteUser, getUser, revokeUserProviderTokens, revokeUserSessions, revokeUserTokens, unban } from '@spinajs/users';

const DAY = 24 * 60 * 60;

export async function suspendForAbuse(uuid: string, reportId: string, moderator: Principal): Promise<'suspended' | 'already-suspended'> {
  try {
    await ban(uuid, `abuse report ${reportId}`, 7 * DAY, moderator);
    return 'suspended';
  } catch (err) {
    if (err instanceof UserIsBanned) {
      return 'already-suspended';
    }
    throw err;
  }
}

export async function suspensionOf(uuid: string): Promise<{ suspended: boolean; reason?: string }> {
  const user = await getUser(uuid);
  if (!user.IsBanned) {
    return { suspended: false };
  }
  return { suspended: true, reason: String(user.Metadata[USER_COMMON_METADATA.USER_BAN_REASON]) };
}

export async function liftSuspension(uuid: string): Promise<void> {
  await unban(uuid);
}

export async function offboard(uuid: string, hrAdmin: Principal): Promise<void> {
  const user = await getUser(uuid);
  try {
    await deactivate(user, hrAdmin);
  } catch (err) {
    // A revocation failure is thrown after IsActive = false was stored; no session may survive it.
    if (!user.IsActive) {
      await revokeUserSessions(user);
      await revokeUserTokens(user);
      await revokeUserProviderTokens(user, 'users.deactivate');
    }
    throw err;
  }
}

export async function closeAccount(uuid: string, actor: Principal): Promise<void> {
  await deleteUser(uuid, actor);
}
```

## How it works

1. `ban()` refuses a user whose ban still runs (`UserIsBanned`), then runs the `users.ban` [hooks](../04-action-hooks.md), which may refuse or shorten it.
2. It writes the four `user:ban:*` keys, ends every session of `user:<Uuid>` (impersonations included) and every API and agent token, removes every stored provider token, and emits `UserBanned`.
3. `deactivate()` and `deleteUser()` follow the same order: hooks, state write, revocations, event.
4. After each action `UserLifecycleMailHook` queues the matching [lifecycle mail](../05-lifecycle-mails.md) (`banned`, `deactivated`, `deleted`, `restored`, `unbanned`).
5. At sign-in, authn asks `UserIdentityStore.status()`, which reports the account as banned (duration aware), inactive or deleted; see [Identity and password stores](../07-identity-and-password-stores.md#login-useridentitystore-and-userpasswordstore).

See [User actions](../03-user-actions.md#the-other-actions) for each action's steps and events.

## Variations

- **Ban and deactivate in one call.** Compose the actions to keep their events and mails: [Compose your own action](../03-user-actions.md#compose-your-own-action).
- **Force a new password instead.** `expirePassword(user, actor)` keeps the account active, ends its sessions and mails the owner to set a new password.
- **Over HTTP.** users-http mounts `POST /users/security/ban/:uuid`, `/deactivate/:uuid`, `/activate/:uuid`, `/unban/:uuid` and `DELETE /users/:uuid`, with fresh authentication and the credential admin rule: [Account lifecycle and sessions](../../users-http/07-lifecycle-and-sessions.md).
- **Find banned users in a query.** `userModel().query().checkIsBanned()` answers whether any matched user carries the ban flag; it ignores the duration. Read `user.IsBanned` for the duration-aware answer.

## Pitfalls

- **The grant at an external provider stays.** The actions delete the stored provider tokens, but do not revoke them at the provider. For Entra, revoke the user's sessions in the directory.
- **Never write the `user:ban:*` keys yourself.** `setUserMeta()` refuses them, and a direct write would skip the event, the mail and the session revocation.
- **`IsBanned` is `false` without metadata.** `User.getByEmail()` does not populate `Metadata`; use `getUser()` or `.populate('Metadata')`.
- **An expired ban leaves its keys.** `IsBanned` is `false` and a new `ban()` is accepted, but `unban()` still sees the flag and removes it.
- **Without an actor the action runs as SYSTEM.** users-http's `AccountDisableHook` does not judge SYSTEM, so an administrator could lock out the last admin. Pass the caller.
- **`deactivate()` is not a ban.** `isActiveUser()` filters inactive accounts but not banned ones; check both when you list who may act.

## See also

- [User actions](../03-user-actions.md)
- [User model and metadata](../01-user-model.md)
- [Impersonation guard and credential admin rule](../13-impersonation-and-credential-admin-guards.md)
- [Add your own rules to account actions](05-add-rules-to-account-actions.md)
- [React to account changes in other services](06-react-to-account-changes.md)
