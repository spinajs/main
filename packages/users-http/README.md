# `@spinajs/users-http`

HTTP API for user accounts: the signed-in user's profile (`GET /user`, on `@Access('user:read')`) and metadata routes (on `@Access('user.metadata:<action>')`), and an administrative API for
listing and editing users, their roles, activation and bans.

Documentation: [docs/users-http](../../docs/users-http/README.md), including how to replace the account guard, the
metadata service, the controllers and the services this package resolves.

Every route sits on `@Access(...)` from `@spinajs/authz-http`. The admin routes check `users:read`, `users:create`,
`users:update` or `users:delete` on the `users` type, so an application grants them with ordinary role grants
(users' `admin.users` role holds `users:*`):

```js
authz: {
  rbac: {
    roles: {
      'user-admin': { grants: ['users:read', 'users:create', 'users:update', 'users:delete'] },
    },
  },
}
```

A conditional grant (for example `{ permission: 'users:update', relation: 'self' }`) never reaches another user's
record: `GET`, `PATCH` and `DELETE` of one user decide it again on that user's row, and the list, create, restore and
the lifecycle routes (activate, deactivate, ban, unban) need a grant on every user. The routes that act through
AuthzAdmin or the account guard (create, update, delete, deactivate, ban, assignable roles) need a signed-in user as the
caller; a service principal is refused there.

Delete, deactivate and ban end every session of the target and keep it out, which is what `@spinajs/authn-http`'s
forced logout `DELETE /authn/admin/users/:uuid/sessions` does. So they ask what it asks, in this order, before the
account guard and any write: fresh authentication (a login within `authn.freshAuth.maxAgeSeconds`, or the caller's
password in the body field `reauthPassword`; `403 fresh_auth_required`, `403 fresh_mfa_required` under `authn.freshAuth.requireMfa`, a wrong
password the login failure `401`, a token or key caller `403 session_required`, an impersonating session `403 impersonating`), then authn's
`CredentialAdminRule` with the action `sessions` (users': `users:credentials`, the target covered, no protected role;
`403 forbidden`, `protected_role`, `escalation`; without a registered rule every call is refused). users' rule
refuses the caller's own account (`403 forbidden`), so the account guard's self-lockout rule is reached only behind an
application rule that admits it. Activate, unban and restore give access back and ask neither.

A `PATCH /users/:uuid` that changes an `Email` or `Login` also needs fresh authentication, the caller's own account
included: the public password reset goes to that address, so the change could hand the account over, and a stolen
session that is no longer fresh must not move its own address and then reset the password. Fresh authentication is a
login within `authn.freshAuth.maxAgeSeconds`, or the caller's password in the body field `reauthPassword` (`403
fresh_auth_required` or `fresh_mfa_required`, a wrong password the login failure `401`); a token or key caller gets `403 session_required` and
an impersonating session `403 impersonating`. A caller enrolled in an MFA step changes their own `Email` only with a
second factor verified within the same age (`403 fresh_mfa_required`), also with `authn.freshAuth.requireMfa` off. A change of another account also needs authn's `CredentialAdminRule`
(action `password-reset`), as `@spinajs/authn-http`'s admin password reset does. Both are asked after the input checks
(a reserved login, an empty role list: `400`) and before the account guard, the role dry run, the uniqueness check and
any write. The rule answers as on the session routes below (`403 forbidden`, `protected_role`, `escalation`), and
without a registered rule such a change is refused. A role-only change and an `Email` or `Login` sent unchanged need
only `users:update`. users' rule checks `users:credentials`, which `@spinajs/users` registers and its `admin.users`
role grants through `users:*`.

## Routes

| Method   | Path                                          | Permission     | What it does                                              |
| -------- | --------------------------------------------- | -------------- | --------------------------------------------------------- |
| `GET`    | `/users`                                      | `users:read`   | Paginated, filterable, sortable list. Headers `X-Total-Count`, `Content-Range` and `Link` |
| `GET`    | `/users/roles`                                | `users:read`   | Roles the caller is allowed to assign                     |
| `GET`    | `/users/:uuid`                                | `users:read`   | One account                                               |
| `GET`    | `/users/byLogin/:login`                       | `users:read`   | One account, addressed by login                           |
| `POST`   | `/users`                                      | `users:create` | Create an account ( inactive, no password, invite sent )  |
| `PATCH`  | `/users/:uuid`                                | `users:update` | Partial update of login / email / role; any other property, `Metadata` included, is refused |
| `DELETE` | `/users/:uuid`                                | `users:delete` + credential admin rule + fresh auth | Soft delete + session revocation |
| `POST`   | `/users/:uuid/invite`                         | `users:update` + credential admin rule + fresh auth | Answer an invitation link, for an account that waits for its invite |
| `PATCH`  | `/users/:uuid/restore`                        | `users:delete` | Clear `DeletedAt`                                         |
| `GET`    | `/users/profile/:login`                       | `users:read`   | Profile through the configured `UserProfileProvider`      |
| `POST`   | `/users/security/activate/:uuid`              | `users:update` | Activate the account                                      |
| `POST`   | `/users/security/deactivate/:uuid`            | `users:delete` + credential admin rule + fresh auth | Deactivate + revoke sessions |
| `POST`   | `/users/security/ban/:uuid`                   | `users:delete` + credential admin rule + fresh auth | Ban for `duration` seconds + revoke sessions |
| `POST`   | `/users/security/unban/:uuid`                 | `users:update` | Lift a ban                                                |
| `GET`    | `/users/security/sessions/:uuid`              | `users:read` + credential admin rule | The user's live sessions, newest first, by handle |
| `DELETE` | `/users/security/sessions/:uuid/:handle`      | `users:update` + credential admin rule + fresh auth | End one session of the user |

## Routes of the signed-in user and metadata

| Method   | Path                                   | Permission              | What it does                                              |
| -------- | -------------------------------------- | ----------------------- | --------------------------------------------------------- |
| `GET`    | `/user`                                | `user:read` (own row)   | The caller's record with its metadata, limited to the fields its roles read |
| `GET`    | `/user/tokens/roles`                   | `user:read` (own row)   | Roles a new token may carry (see below)                   |
| `GET`    | `/user/tokens/profiles`                | `user:read` (own row)   | Profiles a new token may be pinned to                     |
| `GET`    | `/user/tokens/permissions`             | `user:read` (own row)   | Permissions a new token may be narrowed to                |
| `GET`    | `/user/metadata`, `/user/metadata/:key` | `user.metadata:read`    | The caller's own metadata, paginated / one entry          |
| `POST`   | `/user/metadata`                       | `user.metadata:create`  | Add an entry (an existing key is an update)               |
| `PATCH`  | `/user/metadata/:id`                   | `user.metadata:update`  | Update an entry                                           |
| `DELETE` | `/user/metadata/:id`                   | `user.metadata:delete`  | Delete an entry                                           |
| `GET`, `POST`, `PATCH`, `DELETE` | `/user/:uuid/metadata[/...]` | the same, per row | The metadata of another user                              |

`/user` and the token routes answer 403 to a service, agent or other non-user principal. The metadata permissions are
decided on each entry's row: users' `user` role holds them with the `owner` relation (its own entries only), `admin.users`
unconditionally. Reserved keys (credential state such as `2fa:token`) are never listed; a read, update or delete of one
answers 404 as for a missing entry, and a write of one is refused. Credential-bearing metadata (password-reset token, 2FA secret, ban and lockout state)
is left out of every dehydrated user, in this package and everywhere else. A metadata list sorts by `Id`, `Key` or
`Type`; any other `order.column` answers 400.

## Sessions of a user

The two session routes read and end the sessions of authn's `SessionIssuer`. Besides `@Access` (decided on the
addressed row), they need what `@spinajs/authn-http`'s credential admin routes need:

- a caller signed in with a session: a token, key or signature caller gets `403 session_required`, an impersonating
  session `403 impersonating`;
- authn's `CredentialAdminRule` (action `sessions`) answering `ok: true`. users' `AuthzCredentialAdminRule` wants
  `authz.credentials.permission` (default `users:credentials`) at GLOBAL, a target whose rights the caller's strictly
  contain and no protected role on the target; it refuses the caller's own account, whose sessions the owner routes
  (`GET /user/sessions`, `DELETE /user/sessions/:handle`) manage. A refusal answers `403` with `forbidden`,
  `protected_role` or `escalation`; without a registered rule every call is refused (`403 forbidden`);
- for the revoke, fresh authentication: a login within `authn.freshAuth.maxAgeSeconds`, or the caller's password in the
  body field `reauthPassword` (`403 fresh_auth_required` or `fresh_mfa_required`, a wrong password the login
  failure `401`).

`@spinajs/users` registers `users:credentials`; its `admin.users` role (and `admin`, which extends it) holds it
through `users:*`. A list entry carries `Handle` (the issuer's
one-way handle, never the session id), `Created`, `LastSeen` and, when stored, `Ip` and `UserAgent`, so an
administrator can tell the devices apart before ending one. A handle that is not one of this user's sessions answers
`404 session_not_found`. Answers carry `Cache-Control: no-store`. An ended session is audited as `session.revoke`
(reason `admin`, the caller as actor, the handle).

`@spinajs/authn-http` serves four admin routes under `/authn/admin/users/:uuid`: `POST password-reset` (sends the reset),
`POST mfa-reset`, `DELETE sessions` (ends every session of the user, impersonations included) and `DELETE tokens`
(revokes every token of the user). There is no admin route to set a password, expire one or enable two-factor (the
owner enrols), and no login lockout to clear (authn throttles instead). Password and two-factor routes are served by
`@spinajs/authn-http`, not by this package.

The admin routes do not manage user metadata. `UserMetadataController` serves `/user/:uuid/metadata`, which validates one entry at
a time. Another user's metadata needs an unconditional `user.metadata` grant (users' `admin.users`); users' `user` role
reaches only its own, through the `owner` relation.

## Token roles and profiles of the signed-in user

`GET /user/tokens/roles` answers `{ Roles }` and `GET /user/tokens/profiles` answers `{ Profiles }`: what a picker may
offer for `@spinajs/authn-http`'s `POST /user/tokens`, which they never exceed. Both sit on `@Access('user:read')`
decided on the caller's own row, and serve the callers that route serves: a token or key caller gets
`403 session_required`, an impersonating session `403 impersonating`. They answer `404` while no `TokenService` is
registered, and carry `Cache-Control: no-store`.

- Roles: those the create route accepts (each held by the caller at any scope, by authn's `RoleSource`), less those a
  token loses at check time: `authz.token.excludedRoles` and `authz.token.rolePolicy` of the access domain
  (`authz.http.access.domain`). `?profile=<role>` gives those of a token pinned to that profile, and none for a profile
  the create route refuses; a malformed `profile` answers `400`.
- Profiles: authn-token's `TokenProfilePolicy`; none while no such policy is registered (authn-token's default offers
  none). authz-rbac's `TokenRolePolicy.allowedProfiles` is not read: no create or check path reads it.
- A policy that fails or answers anything but a list of role names answers `500`; nothing is offered.

## Handing a new account to its owner

`POST /users` creates the account **inactive** and without a password: `create()` sends the owner an
invite through authn's `PasswordService`. The owner sets a password by redeeming it, which activates
the account. When a step after the role grants fails, the account exists anyway: the answer is still
`200` with the account and `Incomplete: { resendInvite }`, telling whether to send the invite again.
`POST /users/:uuid/invite` makes a new invitation and answers it as a link to pass on; with `{ "mail": true }`
the owner is mailed the same link.

## Role changes and the account guard

Roles are GLOBAL assignments of `user:<Uuid>`. `POST /users`, `PATCH /users/:uuid` (whose `Role` replaces
the account's GLOBAL roles) and `GET /users/roles` go through `AuthzAdmin` with the caller as actor, so
authz-rbac's `AdminGuard` (`authz.admin.guard`) refuses escalation, non-assignable roles, self lockout
and removing the last holder of `privilegedPermission`. A refusal answers `403` (`escalation`,
`protected_role`, `forbidden`, `self_lockout`, `last_holder`, or an action hook on `authz.admin.command`
or `authz.admin.batch` that refuses) or `400` (`unknown_role`, `not_assignable`, `wrong_scope_type`); a
hook that crashes answers `500`. A request without a caller is refused, never run as SYSTEM.
The `Role` list filter matches the GLOBAL holders of the named roles; `Role` is not sortable.

Delete, deactivate and ban are not AuthzAdmin commands. After fresh authentication and the credential admin rule
(see the top of this file) they go through `AccountDisableHook`, a before hook on the `users.delete`,
`users.deactivate` and `users.ban` actions, which reads the same `authz.admin.guard` switches.
A `PATCH` that removes a role goes through the `AccountGuard` service (`assertCanDemote`) before AuthzAdmin sees the
batch. Both ask `AccountStanding`, which holds the rules.

The account guard counts another holder of `privilegedPermission` as a witness only when the registered
`AccountStatusSource` (users' `UserAccountStatusSource`) answers `true` for it and its row is active,
unbanned and undeleted. An account with an expired password or a pending invite is no witness. A source
that is missing, throws or answers anything but a `Map` with `true` counts no witness, so the last
privileged account stays. The target itself counts as privileged while its row is active, unbanned and
undeleted, whatever the source says: a password reset or an accepted invite can still bring it back.
The guard never asks the source about the target. It searches role by role, asks about at most 100
holders per call and tries only the first in-service holder of each role, so a role every account
holds usually costs one call.

```js
authz: {
  admin: {
    guard: {
      // no self-deactivation, self-deletion, self-ban
      preventSelfLockout: true,
      // never take the last account in service holding privilegedPermission out of service
      preventLastPrivilegedRemoval: true,
      privilegedPermission: 'users:update',
    },
  },
}
```

An absent switch is on. Change the rules of both with a subclass of `AccountStanding`, see
[Account guard](../../docs/users-http/08-account-guard.md):

```ts
DI.register(MyAccountStanding).as(AccountStanding);
```

This package's config fragment declares the `users:read`, `users:create`, `users:update` and
`users:delete` permissions.
