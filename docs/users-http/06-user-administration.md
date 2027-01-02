# User administration

The `Users` controller is the administrative API for accounts at `/users`: list with filters and sorting, read one, create an account and invite its owner, make an invitation link, change its login, email and roles, soft delete and restore it. Role changes go through `AuthzAdmin` with the caller as actor, so authz-rbac's admin guard decides escalation and lockout.

## Routes

| Method | Path | Permission | Extra checks | Answer |
| --- | --- | --- | --- | --- |
| `GET` | `/users` | `users:read` on every user | | `User[]`, headers `X-Total-Count`, `Content-Range` and `Link` |
| `GET` | `/users/roles` | `users:read` (any grant) | a signed-in user caller | `string[]`: roles the caller may grant |
| `GET` | `/users/:uuid` | `users:read` on that row | | `User` |
| `GET` | `/users/byLogin/:login` | `users:read` on that row | | `User` |
| `POST` | `/users` | `users:create` on every user | a signed-in user caller; `AuthzAdmin` per role | `User` (inactive, invite sent), maybe `Incomplete` |
| `PATCH` | `/users/:uuid` | `users:update` on that row | a signed-in user caller; fresh auth and the `authn.admin.credentials` action when `Email` or `Login` changes, and a recent second factor of an enrolled caller for the own `Email`; `AccountGuard.assertCanDemote` when a role is removed; `AuthzAdmin` | `200` |
| `DELETE` | `/users/:uuid` | `users:delete` on that row | fresh auth; the `authn.admin.credentials` action (`sessions`); `AccountDisableHook` on `users.delete` | `200` |
| `POST` | `/users/:uuid/invite` | `users:update` on that row | fresh auth; the `authn.admin.credentials` action (`password-reset`) | `{ url, expiresAt, mailed }`, `Cache-Control: no-store` |
| `PATCH` | `/users/:uuid/restore` | `users:delete` on every user | | `200` |

`GET /users`, `GET /users/:uuid` and `GET /users/byLogin/:login` take the `include` query argument (`@Include(User, ['Metadata'])`: `?include=Metadata`, repeated, or a JSON array; any other name `400`) to populate the metadata relation, and answer only the fields the `users:read` grant reads. `GET /users/byLogin/:login` works for every `users:read` grant, also one that does not read `Login`.

## List: filtering, sorting, paging

Each of `pagination`, `order` and `filter` is one JSON-encoded query argument: `?pagination={"page":0,"limit":50}&order={"column":"Login","order":"ASC"}`. `order` is read by `@Sort(User, { default: 'CreatedAt', order: SortOrder.DESC })`: the sortable columns are the `@Sortable()` columns of `User`. See [Pagination and ordering](../orm-http/05-pagination-and-order.md).

| Field | Default | Rule |
| --- | --- | --- |
| `pagination.page` | `0` | zero-based |
| `pagination.limit` | `10` | capped at `100` |
| `order.column` | `CreatedAt` | the `@Sortable()` columns of `User`: `Uuid`, `Login`, `Email`, `IsActive`, `CreatedAt`, `LastLoginAt`, `DeletedAt`; anything else `400`. Read per request from the user model (`userModel()`), so `@Sortable()` columns a `User` subclass registered as `RBAC_USER_MODEL` adds are sortable too |
| `order.order` | `DESC` | `ASC`, `DESC` (any case); anything else `400` |
| `include` | none | `Metadata`; anything else `400` |
| `filter` | none | the columns below; see [Filtering](../orm-http/03-filtering.md) |

| Filter column | Operators | Meaning |
| --- | --- | --- |
| `Uuid` | `eq` | |
| `Email`, `Login` | `eq`, `like` | |
| `CreatedAt` | `eq`, `gte`, `lte`, `lt`, `gt` | |
| `LastLoginAt`, `DeletedAt` | `eq`, `gte`, `lte`, `lt`, `gt`, `isnull`, `notnull` | A `DeletedAt` condition anywhere in the filter also lists soft-deleted accounts |
| `IsActive` | `eq` | |
| `Role` | `eq`, `in-set` (holds any), `neq`, `nin-set` (holds none) | Live GLOBAL assignments of the named roles in `authz_assignment`. `Value` is one role name or a list of them; a missing value, an empty list, or a value or member that is not a non-empty string (`null`, `''`, a number) answers `400` (`Operator '<op>' for column 'Role' takes one or more role names`). An unknown role name is no error: no one holds it |
| `user:niceName` | `eq`, `neq`, `like`, `b-like`, `e-like` | The `user:niceName` metadata value; `like` contains, `b-like` ends with, `e-like` begins with the value, matched literally as for a model column |

A caller whose `users:read` grant reads only some fields may filter only by those, and sort only by those and by the default `CreatedAt`. Anything else, nested filter groups included, answers `400` (`Column 'Email' is not answered by this list, so it cannot be filtered on`, or `sorted by`). Two filter columns are not columns of the user:

- `Role` needs the field `Role` in the grant. The answer never holds the roles, so name it only for callers who may learn them.
- `user:niceName` needs `Metadata.Value` (`Metadata` covers it), the field that shows the value with `include=Metadata`.

The list sorts by `CreatedAt` by default, for every caller, so any caller may also ask for that sort.

The body is the plain array of users. The paging data travels in the headers of a [`PagedOk` reply](../http/10-responses.md#list-replies): the total of the filtered list in `X-Total-Count`, the range of the page in `Content-Range`, and the first, previous, next and last page in `Link`. A link repeats the filter, the sort and the page size of the request, with `pagination` URL-encoded; a long filter gets only the `next` link, see [List replies](../http/10-responses.md#list-replies). Its target is a path without a host: resolve it against the address you called, `new URL(target, res.url)`. Behind a proxy that strips a path prefix it lacks that prefix.

```http
GET /users?pagination={"limit":2,"page":1}

HTTP/1.1 200 OK
X-Total-Count: 5
Content-Range: items 2-3/5
Link: </users?pagination=%7B%22limit%22%3A2%2C%22page%22%3A0%7D>; rel="first", </users?pagination=%7B%22limit%22%3A2%2C%22page%22%3A0%7D>; rel="prev", </users?pagination=%7B%22limit%22%3A2%2C%22page%22%3A2%7D>; rel="next", </users?pagination=%7B%22limit%22%3A2%2C%22page%22%3A2%7D>; rel="last"
```

## How it works

### Create: `POST /users`

1. `userActor(caller)` refuses anything but a signed-in user principal (`403`); `requireEveryUser(users:create)` refuses a conditional grant (`403`).
2. `roleList()` (from `@spinajs/users`) normalises `Role` (one name or a list) to unique, trimmed names.
3. `create()` of `@spinajs/users` creates the account **inactive** and without a password, grants the roles at GLOBAL through `AuthzAdmin` as the caller, and sends the owner an invite through authn's `PasswordService`. One refused role refuses the request, with the statuses of [step 6 of the update](#update-patch-usersuuid); nothing is created.
4. `UserAlreadyExists` becomes `409` with `parameter: [{ instancePath: '/Email', keyword: 'duplicate', ... }]` naming the clashing fields.
5. `UserCreatedIncomplete` (a step after the role grants failed): the account exists, so the answer is still `200` with the account and `Incomplete: { resendInvite }`.
6. A refusal by a `users.create` [action hook](../users/04-action-hooks.md) answers `403` `{ error: 'action_refused', code }` (`hook_error` for a hook that failed); nothing is created. `PATCH /users/:uuid` (`users.update`), `PATCH /users/:uuid/restore` (`users.restore`) and `DELETE /users/:uuid` (`users.delete`) answer their own refusals the same way; a refused `PATCH /users/:uuid` changes nothing, roles included.

### Invitation link: `POST /users/:uuid/invite`

For an account whose owner has not set a password yet: an application without mail, a mail that got lost, or a link that expired. The answer holds the link once; the administrator passes it on.

1. `userActor()`. A `PasswordService` that hands out no links (`inviteLink()` is optional in the contract; `@spinajs/authn-local` has it) answers `404 not_found`.
2. Fresh authentication, then `userRowFor(users:update)`, then `withCredentialAdmin(caller, uuid, 'password-reset', ...)`, with the refusals of [step 3 of the update](#update-patch-usersuuid). The link lets its holder set the password, so the route asks what authn-http's admin password reset asks.
3. [`PasswordService.inviteLink()`](../authn-local/06-reset-and-invite.md) makes the link with the caller as actor. It voids every earlier invitation of the account, mailed or not. With `mail: true` the owner is also sent the same link, and `mailed` tells whether that worked.
4. An account that does not wait for an invitation answers `400`, with one message for an active, a banned and a switched-off account. An `authn.password.invite` hook that refuses answers `403 action_refused` with its `code`.

The audit entry (`password.reset.request`, `data: { purpose: 'invite', via: 'link', mailed }`) names the caller, never the link. An `authn.local.reset.url` that is not an absolute URL answers `500`; the logged error names the key.

- **An invitation mail that is still in the queue voids the link.** `POST /users` asks for that mail, and the mail issues its own secret when it is delivered, also when the sending then fails. Call this route only when no invitation mail is on its way.
- **Code that wants the link asks for it at creation**: `create(..., { inviteLink: true })` [answers the link and asks for no mail](../users/03-user-actions.md#invite-a-new-employee-without-mail).
- **An installation without mail always sets `authn.local.mail.delivery: 'inline'`**, with the keys of [this configuration](../users/03-user-actions.md#invite-a-new-employee-without-mail). With the shipped `'queue'` settings the `PasswordService` refuses to start outside development and test, so neither this route nor `POST /users` works. With `'inline'`, `POST /users` still tries the mail, in the process right after its answer: the attempt fails, a warning is logged, and nothing is left in a queue to void the link.
- **Do not activate an invited account.** Using the link activates it. `activate()` ends the wait for the invitation: this route answers `400` from then on, and the account still has no password.
- **Handing out the link vouches for the address**: the account's address is [verified](../authn-local/06-reset-and-invite.md#important-behaviour) once the link is used, although nobody proved it.
- **An account with a protected role gets no link here.** The credential admin rule refuses it with `protected_role` (`authz.impersonation.protectedRoles`, `['admin']` by default), and with `escalation` when the caller does not hold more rights than the account. With mail, the owner asks for a password reset (`POST /auth/password/reset-request`): it also reaches an account that waits for its invitation, the reset completes the invitation, and nobody else sees the secret. Without mail, invite a second administrator with `create(..., { inviteLink: true })` from code.

### Update: `PATCH /users/:uuid`

1. `userActor()`, then `userRowFor(users:update)`: the row is loaded as `SYSTEM` with its metadata and a conditional grant is decided on it.
2. A new `Login` must not be reserved (`assertLoginNotReserved`, `400`). A `Role` that normalises to `[]` answers `400`.
3. When `Email` or `Login` actually changes:
   1. for the caller's own `Email`, a recent second factor (`assertRecentMfa()`) when the caller is enrolled in a step of `authn.mfa.steps`: one verified within `authn.freshAuth.maxAgeSeconds`, else `403 fresh_mfa_required`, whatever `authn.freshAuth.requireMfa` says;
   2. fresh authentication (`freshAuthRefusal()`): a login within `authn.freshAuth.maxAgeSeconds`, or `reauthPassword` in the body; `403 fresh_auth_required`, `fresh_mfa_required` (under `authn.freshAuth.requireMfa`), `session_required`, `impersonating`, or the login failure `401`;
   3. on another account, steps 5 to 10 run inside `withCredentialAdmin(caller, uuid, 'password-reset', ...)`, as authn's `authn.admin.credentials` action. Its `CredentialAdminRule` refuses with `403 forbidden`, `protected_role` or `escalation`, or `404 not_found`; another hook of the action answers `403 { error: 'action_refused', code }`.
4. `reauthPassword` is dropped from the DTO.
5. With `Role`: `target.globalRoles()` of `@spinajs/users` reads the current GLOBAL roles, `replacementCommands()` builds a grant per added role and a `revokeWhere` per removed one. A removal first asks `AccountGuard.assertCanDemote(caller, target, kept)`.
6. The `AuthzAdmin` batch runs as a **dry run**: a refusal answers the [status of its code](../authz-http/01-protecting-routes.md#refused-admin-commands) before anything is written: `403` (`escalation`, `protected_role`, `forbidden`, `self_lockout`, `last_holder`, or an `authz.admin.command` or `authz.admin.batch` [action hook](../authz/15-action-hooks.md) that refuses, with `error: 'action_refused'` and the hook's `code` in the body), or `400` (`unknown_role`, `not_assignable`, `wrong_scope_type`). A hook that crashes answers `500`. A removed role the caller could not grant is refused here too (`escalation`).
7. `assertUserUnique()` checks a changed login, and a changed email of another account (`409`). On the caller's own account a taken email is not reported and a new `Email` is not written: `requestEmailChange()` of `@spinajs/users` keeps it pending and mails it a confirmation link; see [Own email change](#own-email-change-waits-for-confirmation). A refusal by a `users.email.change` hook answers `403` `{ error: 'action_refused', code }`, too many requests answer `429` with `Retry-After`, and in both cases nothing is written, the `Login` and `Role` beside it included.
8. `updateUser()` of `@spinajs/users` writes `Login`, and the `Email` of another account, so the `users.update` [action hooks](../users/04-action-hooks.md) run. A refusal answers `403` `{ error: 'action_refused', code }` and nothing is written, roles included; a login or email a hook changed is checked again (`409` when taken).
9. The batch runs for real. When it fails, the row gets its previous `Login`, `Email` and verified mark (`EmailVerifiedAt`) back.
10. When `Email` changed at once (another account) and the old address was verified, or `authn.login.requireVerifiedAddress` is on, `PasswordService.requestVerification()` mails the new address a verify link. A failure is logged; the change stays. The request is throttled per account: a second change within a minute, for example to correct a typo, mails no link. The answer is still `200`, and the `users-http` log has a warning with the uuid and the wait. Ask for the link again later, or let the user do it with `POST /auth/verify/request`.

```mermaid
sequenceDiagram
  participant C as Client
  participant U as Users
  participant F as FreshAuth
  participant G as authn.admin.credentials
  participant A as AccountGuard
  participant Z as AuthzAdmin
  C->>U: PATCH /users/:uuid { Email, Role, reauthPassword }
  U->>U: userRowFor(users:update)
  U->>F: own Email of an enrolled caller: a recent second factor
  U->>F: fresh authentication (Email changes)
  U->>G: withCredentialAdmin(caller, target, password-reset): rule and hooks, then the rest
  U->>A: assertCanDemote(caller, target, kept)
  U->>Z: execute(batch, dryRun)
  U->>U: assertUserUnique
  alt the caller's own account
    U->>U: requestEmailChange (users.email.change hooks): pending, link mailed
    U->>U: updateUser (Login only)
    U->>Z: execute(batch)
    U-->>C: 200 { EmailPending }
  else another account
    U->>U: updateUser (users.update hooks)
    U->>Z: execute(batch)
    U->>U: requestVerification (the new address must be proven)
    U-->>C: 200
  end
```

#### Own email change waits for confirmation

When the addressed account is the caller's own, the new mailbox must be proven first. The route answers `200 { "EmailPending": "<new address>" }` and `Email` stays:

1. The new address is kept in the account's metadata (`user:email:pending`), and gets a link of `authn.local.verify.url`. The current address gets the [`emailChangeRequested` mail](../users/05-lifecycle-mails.md).
2. The page behind the link posts `{ secret }` to `POST /auth/verify`. Only then is `Email` written, already verified.
3. A password change or reset cancels the pending change. A new request replaces it.

An address another account holds gets the same answer: nothing is pending, no link is mailed, and the holder is told. So the `Email` field does not reveal which addresses have an account. The `Login` field still does: a login may be an email address, and one that another account holds as its login or email answers `409`.

What this gives: the new mailbox is proven to exist and to be read by whoever asked, the current address is told before anything moves, and a password change or reset cancels the change as long as the link was not used. Who asks is proven before that: by a recent login or the password, and for a caller enrolled in an MFA step by a recent second factor too. An enrolled user who can no longer answer any step and has no recovery code left needs an administrator to change the address.

This needs a `PasswordService` with `requestAddressChange()`, such as `@spinajs/authn-local`. Without one, the caller's own email change fails with `500`; an administrator's change of another account still works.

### Delete and restore

1. `DELETE /users/:uuid`: `userActor()`, fresh authentication, `userRowFor(users:delete)`, then `withCredentialAdmin(..., 'sessions')` runs `deleteUser(target, caller)` of `@spinajs/users` as its effect. The `users.delete` action asks `AccountDisableHook` first ([Account guard](08-account-guard.md)); then `DeletedAt` is stamped and every session of the account ends.
2. `PATCH /users/:uuid/restore`: any caller with an unconditional `users:delete`, a service or an agent principal included, as for activate and unban. `everyUserRow(users:delete)` reads the row including deleted ones, then `restoreUser(target, caller)` of `@spinajs/users`: not deleted answers `400`; else the `users.restore` hooks run, `DeletedAt` is cleared and `UserRestored` is emitted. `IsActive` is not changed: restoring is not activating. The sessions and tokens the deletion ended stay ended.

### Assignable roles: `GET /users/roles`

For every role of authz-rbac's `RoleStore` whose `assignable` is not `false`, it runs a dry-run `assignment.grant` at GLOBAL as the caller, and lists the roles `AuthzAdmin` accepts. A UI built on it offers no role the update would refuse.

## Request bodies

`CreateUserDto` (`$id: 'arrow.common.createUserDto'`):

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `Login` | `string` | yes | 3 to 32 characters; not a reserved `__name__` login |
| `Email` | `string` | yes | `format: email` |
| `Role` | `string \| string[]` | yes | Role name (`ROLE_NAME_PATTERN`, no edge whitespace), or 1 to 16 unique names |
| `Metadata` | object | no | Extra metadata; protected keys are refused |

`UpdateUserDto` (`$id: 'arrow.common.updateUserDto'`, `additionalProperties: false`):

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `Login` | `string` | no | 3 to 32 characters |
| `Email` | `string` | no | `format: email` |
| `Role` | `string \| string[]` | no | Replaces the account's GLOBAL roles; `[]` is refused |
| `reauthPassword` | `string` | no | The caller's password, for fresh authentication when `Email` or `Login` changes |

`InviteUserDto` (`$id: 'arrow.common.inviteUserDto'`, `additionalProperties: false`):

| Field | Type | Required | Rule |
| --- | --- | --- | --- |
| `mail` | `boolean` | no | Also mail the link to the owner; `false` by default |
| `reauthPassword` | `string` | no | The caller's password, for fresh authentication |

`DELETE /users/:uuid` takes `reauthPassword` in its body for the same reason.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `Users` controller | Class key `Users`; singleton; mounted by the controller scan | `Users` | none | Subclass and `DI.register(Mine).as(Users)`. Protected hook: `asDuplicateResponse(work)`. See [Controller overrides](10-controller-overrides.md). |
| `AccountGuard` | Abstract class key `AccountGuard`; `@Autoinject` into `Users`; the role replacement only | `DefaultAccountGuard` | yours | See [Account guard](08-account-guard.md). |
| `AccountDisableHook` | `ActionHook` on `users.deactivate`, `users.ban`, `users.delete` | `AccountDisableHook` | a hook of yours beside it | See [Account guard](08-account-guard.md). |
| `CredentialAdminRule` | an `ActionHook` class on `authn.admin.credentials`, run through the DI `Hooks` | users' `AuthzCredentialAdminRule` | yours | See [Host services](11-host-services.md#credentialadminrule-protect-a-break-glass-account). Without one, identity changes of another account, invitation links and deletes answer `403 forbidden`. |
| `FreshAuth` | authn-http policy, resolved per call | `FreshAuth` | | Configure `authn.freshAuth.maxAgeSeconds`. |
| `AuthzAdmin` | `AuthzService.admin()` of the root container | authz-rbac's | | Configure `authz.admin.guard`; see `@spinajs/authz-rbac`. |
| `RoleStore`, `AssignmentStore` | authz-rbac stores, resolved per call | authz-rbac's | | Without a `RoleStore`, `GET /users/roles` answers `500` (`AuthzConfigError`). |

## Important behaviour

- A conditional `users:<action>` grant (for example `self`) works on `GET /users/:uuid`, `GET /users/byLogin/:login`, `PATCH /users/:uuid` and `DELETE /users/:uuid`, decided on the row. The list, create and restore refuse it.
- A role assigned in one scope (`-s org:7`), or a token limited to one, is a conditional grant too: the row routes decide it on the user's row (a user outside that scope is refused), and the list, create, restore and lifecycle routes refuse it. So is a `$global` role with a deny role in one org: its residual on the type is `not under org:7`, and the routes that need every user refuse it.
- Every row is read as `SYSTEM`; the list runs its query and count as `SYSTEM` after `requireEveryUser()`.
- `Role` **replaces** the GLOBAL roles. Roles at other scopes are not touched. A list with the current roles plus one adds that one.
- The update is not one transaction: the row is written first, then the role batch. The dry run before them catches every refusal `AuthzAdmin` can give in advance; if the batch still fails, the login, the email and its verified mark are written back to their previous values and the error is returned. Secrets mailed to the new address meanwhile are void. What the write already did is not undone: the links mailed to the address before stay void, and the `emailChanged` mail was sent.
- A role-only change, and an `Email` or `Login` sent unchanged, need only `users:update`.
- An `Email` or `Login` change of the caller's own account needs fresh authentication but not the credential admin rule (users' rule refuses one's own account). The `Email` of a caller enrolled in an MFA step also needs a recent second factor; the client sends it to [`POST /auth/mfa/step-up`](../authn-http/08-login-logout-and-mfa-routes.md#post-authmfastep-up) and retries.
- The caller's own new `Email` waits for confirmation and the answer is `{ EmailPending }`; another account's `Email` changes at once. When the write or the role batch fails after the request, the pending address stays; asking again replaces it.
- An `Email` an administrator changed is unverified until its owner proves it: `updateUser()` clears `EmailVerifiedAt` and voids the verify, reset and invite links and the email code mailed to the old address. The old address gets the [`emailChanged` mail](../users/05-lifecycle-mails.md). Send the invite again (`POST /users/:uuid/invite`) after you fix the address of an invited account.
- `Metadata` is not accepted on `PATCH`; use the [metadata routes](04-user-metadata-routes.md).
- What `PATCH /users/:uuid` writes goes through `updateUser()`, so the `users.update` [action hooks](../users/04-action-hooks.md) run on it (step 8), on a role-only change too. `POST /users` runs `users.create`, `DELETE /users/:uuid` runs `users.delete`, and `PATCH /users/:uuid/restore` runs `users.restore`.
- Only the route's own action and the role change (`authz.admin.command`, `authz.admin.batch`) map to `403 action_refused`. A refusal of another action it runs inside it is answered as that error is.
- The `Role` filter reads `authz_assignment` on the users model's connection; assignments kept on another connection are missed. `Role` is not sortable.
- The list always joins the `user:niceName` metadata value.

## Best practices

- Build role pickers from `GET /users/roles`, not from the configured role list.
- Send `reauthPassword` with every `PATCH` that may change `Email` or `Login`, and with `DELETE`, when the admin UI cannot tell how old the session is.
- On `200` with `Incomplete.resendInvite: true`, offer "resend invite" with `POST /users/:uuid/invite` instead of retrying `POST /users`: a retry answers `409`.
- Raise `authn.local.invite.ttlSeconds` (900 seconds by default) when links are passed on by hand. Show the link once, and do not store or log it in the client.
- Filter soft-deleted accounts with `DeletedAt notnull` to build a recycle bin, then restore from it.

## Patterns and antipatterns

```ts
// Don't: send only the role to add. Role replaces the GLOBAL roles, so this removes every other one.
await api.patch(`/users/${uuid}`, { Role: 'reports' });

// Do: send the full list you want the account to hold.
await api.patch(`/users/${uuid}`, { Role: [...currentRoles, 'reports'] });
```

## Examples

### Create an account and handle an incomplete invite

```ts sample
interface CreatedUser {
  Uuid: string;
  Login: string;
  Email: string;
  IsActive: boolean;
  Incomplete?: { resendInvite: boolean };
}

type Api = (path: string, init?: RequestInit) => Promise<Response>;

/** Creates an invited account; returns what the admin UI should tell its operator. */
export async function inviteUser(api: Api, login: string, email: string, roles: string[]): Promise<string> {
  const res = await api('/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ Login: login, Email: email, Role: roles }),
  });

  if (res.status === 409) {
    const body = (await res.json()) as { parameter?: Array<{ params: { field: string } }> };
    return `already in use: ${(body.parameter ?? []).map((p) => p.params.field).join(', ')}`;
  }
  if (!res.ok) {
    return `refused (${res.status})`;
  }

  const user = (await res.json()) as CreatedUser;
  return user.Incomplete?.resendInvite ? `created ${user.Login}; the invite was not sent, resend it` : `invited ${user.Login}`;
}
```

### List administrators who never signed in

```ts sample
type Api = (path: string) => Promise<Response>;

export async function idleAdmins(api: Api): Promise<{ total: number; logins: string[] }> {
  const filter = {
    op: 'and',
    filters: [
      { Column: 'Role', Operator: 'in-set', Value: ['admin', 'admin.users'] },
      { Column: 'LastLoginAt', Operator: 'isnull', Value: null },
    ],
  };
  const query = new URLSearchParams({
    filter: JSON.stringify(filter),
    order: JSON.stringify({ column: 'CreatedAt', order: 'ASC' }),
    pagination: JSON.stringify({ page: 0, limit: 100 }),
  });

  const res = await api(`/users?${query.toString()}`);
  const rows = (await res.json()) as Array<{ Login: string }>;
  return { total: Number(res.headers.get('X-Total-Count')), logins: rows.map((r) => r.Login) };
}
```

## Related

- [Account lifecycle and sessions](07-lifecycle-and-sessions.md): activate, deactivate, ban and sessions of the same accounts.
- [Account guard](08-account-guard.md): the self lockout and last privileged account rules.
- [Setup and access](01-setup-and-access.md): how a conditional grant is decided on the row.
- [`@spinajs/users`](../users/README.md): `create()`, `deleteUser()`, `assertUserUnique()` and the invite flow.
