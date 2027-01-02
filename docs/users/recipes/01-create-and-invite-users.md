# Create user accounts and invite people

Create accounts from your own code with `create()`: with a password you pick, or as an invite that mails the owner a link to set one. Roles, metadata, the password policy, uniqueness and the lifecycle mail come with the same call.

## When to use

- Seeding staff or test accounts from a script or a migration.
- An "invite a colleague" feature: an administrator enters an email, the colleague sets the password.
- Importing accounts from another system.

## What you need

- Packages: `@spinajs/users`, `@spinajs/authn-local` (its `PasswordService` checks and sets, its `PasswordResetService` invites; importing users brings it in).
- The authz host booted with the RBAC stores: `create()` grants roles through `AuthzAdmin`.
- `authz.rbac.defaultRoles` when a new account should get roles without naming them (see [Default roles](../12-default-roles.md)).
- For invites: a `PasswordMailer` that can deliver. users registers `EmailPasswordMailer`; configure it as [Password mails](../../email/08-password-mailer.md) says.

## Steps

1. Give new accounts a role by default. users ships no default, so without this a new account holds no role.

```ts
// config/authz.ts
export default {
  authz: {
    rbac: {
      defaultRoles: ['user'],
    },
  },
};
```

2. Create the account. With `Password`, the password is checked against the policy and set. Without it, the account is marked invite-pending and `PasswordResetService.invite()` mails the link at once.
3. Activate an account you created with a password. `create()` always makes the account inactive; an invited account is activated when its owner redeems the invite.
4. Pass the calling principal as the third argument when the call acts for a person. `AuthzAdmin` then checks that this person may grant the roles.
5. Handle the two errors that are part of normal use: `UserAlreadyExists` (a taken login or email) and `UserCreatedIncomplete` (the account exists, but a later step such as the invite failed).

```ts sample
import { DI } from '@spinajs/di';
import { PasswordResetService } from '@spinajs/authn/contracts';
import type { Principal } from '@spinajs/authz';
import { UserAlreadyExists, UserCreatedIncomplete, activate, create } from '@spinajs/users';

export type InviteResult = { status: 'invited'; uuid: string } | { status: 'invite-resent'; uuid: string } | { status: 'taken'; fields: string[] };

/** A ready-to-use account, for seeds and scripts. Runs as SYSTEM. */
export async function createStaffAccount(email: string, login: string, password: string): Promise<string> {
  const { User: user } = await create({ Email: email, Login: login, Password: password }, ['user']);
  await activate(user);
  return user.Uuid;
}

/** An invite on behalf of a signed-in administrator; the new account gets authz.rbac.defaultRoles. */
export async function inviteColleague(email: string, login: string, department: string, invitedBy: Principal): Promise<InviteResult> {
  try {
    const { User: user } = await create({ Email: email, Login: login, Metadata: { 'hr:department': department } }, undefined, invitedBy);
    return { status: 'invited', uuid: user.Uuid };
  } catch (err) {
    if (err instanceof UserAlreadyExists) {
      return { status: 'taken', fields: (err.data as { fields: string[] }).fields };
    }

    if (err instanceof UserCreatedIncomplete && err.data.resendInvite) {
      const resets = await DI.resolve(PasswordResetService);
      await resets.invite({ type: 'user', id: err.data.user }, { now: new Date(), purpose: 'request' });
      return { status: 'invite-resent', uuid: err.data.user };
    }

    throw err;
  }
}
```

## How it works

1. `create()` validates the email and login, refuses a reserved login (`__name__`), checks the password policy and the metadata keys, and refuses a taken login or email (soft-deleted accounts included).
2. It dry-runs the role grants through `AuthzAdmin`, then runs the `users.create` [action hooks](../04-action-hooks.md). Nothing is written before this point.
3. It inserts the row, sets the password or marks the invite, and grants the roles at GLOBAL. If the password or a grant fails, the row is removed again.
4. It writes the metadata, emits `UserCreated` and, without a password, sends the invite. A failure here leaves the account and throws `UserCreatedIncomplete`.
5. With a password, `UserLifecycleMailHook` queues the `created` [lifecycle mail](../05-lifecycle-mails.md).

The full step list is in [User actions](../03-user-actions.md#createdata-roles-actor--system-opts).

## Variations

- **Explicit roles replace the defaults.** `create(data, ['partner'])` grants only `partner`; the defaults are not merged in.
- **Keep the old id when importing.** `ICreateUserData.Id` sets the numeric id: `create({ Id: 1042, Email, Login }, ['user'])`.
- **Let people sign up themselves.** Set `users.registration.enabled: true`; `POST /auth/register` of `@spinajs/authn-http` then creates accounts through `create()`. See [Self-service registration](../18-self-service-registration.md) and [Registration route](../../authn-http/22-registration-route.md).
- **Invite without mail.** `create(data, roles, actor, { inviteLink: true })` answers the invitation as `Invite: { url, expiresAt, mailed }` for the administrator to pass on, and mails nothing. It needs three configuration keys, also in an application that never mails: see [Invite a new employee without mail](../03-user-actions.md#invite-a-new-employee-without-mail). For an account that exists, use `PasswordResetService.inviteLink()` or `POST /users/:uuid/invite` of users-http. An invitation mail that is still in the queue [voids the link](../../users-http/06-user-administration.md#invitation-link-post-usersuuidinvite) when it is delivered.
- **Create accounts over HTTP.** `POST /users` of [`@spinajs/users-http`](../../users-http/06-user-administration.md) invites an account as the calling administrator, with the same checks.
- **From the command line.** `rbac:user-create` does the same from the CLI; see [CLI commands](../17-cli-commands.md).
- **Activate on creation.** A `users.create` hook can set `IsActive` on the unsaved user, for example for a trusted email domain: [Action hooks](../04-action-hooks.md#activate-accounts-from-a-trusted-domain).

## Pitfalls

- **An HTTP handler that calls `create()` without `actor` runs as SYSTEM**, which skips `AuthzAdmin`'s guard: any caller could grant any role. Pass the caller's principal.
- **Every new account is inactive.** An account created with a password cannot sign in until you call `activate()` or a hook sets `IsActive`.
- **Reserved metadata keys are refused.** `user:ban:*`, `user:invite:*`, `user:pwd:*` and the other [reserved prefixes](../01-user-model.md#reserved-keys-logins-and-markers) throw `InvalidArgument`. Use your own prefix (`hr:`, `billing:`).
- **A deleted account still holds its login and email.** `deleteUser()` is a soft delete, so creating the same login again throws `UserAlreadyExists`.
- **`resendInvite: false` does not mean a mail went out.** Without a working `PasswordMailer` the invite completes without one. Check the mail setup when invites go missing.

## See also

- [User actions](../03-user-actions.md)
- [Default roles](../12-default-roles.md)
- [Lifecycle mails](../05-lifecycle-mails.md)
- [Suspend, ban and delete accounts](02-suspend-ban-and-delete-accounts.md)
- [Add your own rules to account actions](05-add-rules-to-account-actions.md)
