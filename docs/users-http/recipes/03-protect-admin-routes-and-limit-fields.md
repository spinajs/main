# Protect the admin routes and limit the fields each role sees

Split user administration into roles by job: support looks accounts up without seeing email addresses, moderators suspend accounts, user admins create accounts and change roles. The shipped routes enforce it with ordinary grants, field sets, fresh authentication and the account guard, and the client hides what the caller may not do.

## When to use

- Several teams use the admin screen, each with less than full control.
- Personal data (email addresses, sign-in times) must not reach staff who do not need it.
- You want admin sessions to need a recent password for destructive actions, and mass lock-outs to be slowed down.

## What you need

- Packages: `@spinajs/users-http`, `@spinajs/authz-http` (for `POST /user/access/checks`).
- The permissions the package declares: `users:read`, `users:create`, `users:update`, `users:delete`, and users' `users:credentials`; see [Setup and access](../01-setup-and-access.md#permissions-per-route-family).

## Steps

1. Map each job to the routes it needs:

| Job | Routes | Grants |
| --- | --- | --- |
| Look accounts up | `GET /users`, `GET /users/:uuid`, `GET /users/byLogin/:login` | `users:read` |
| Lift a suspension, switch on | `POST /users/security/unban/:uuid`, `.../activate/:uuid` | `users:update` |
| Suspend, switch off, delete | `POST .../ban/:uuid`, `.../deactivate/:uuid`, `DELETE /users/:uuid` | `users:delete` and `users:credentials`, and every permission the account holds |
| Restore a deleted account | `PATCH /users/:uuid/restore` | `users:delete` |
| Create accounts | `POST /users` | `users:create` and `authz:assignments.manage` |
| Change roles | `PATCH /users/:uuid` with `Role` | `users:update` and `authz:assignments.manage` |

2. Write the roles. A `fields.read` list on the `users:read` grant cuts every answer of the read routes to those fields. `users:read`, `users:update` and every other grant here must be unconditional: the list, create, restore and lifecycle routes refuse a conditional one.
3. Keep the guards on and tighten the limits: a shorter fresh-auth window for admin sessions, a lower budget for the lifecycle routes.

```ts sample
const config = {
  authz: {
    permissions: { 'authz:assignments.manage': {} },
    rbac: {
      roles: {
        // Finds accounts and their state; never sees an email address.
        support: {
          grants: [{ permission: 'users:read', fields: { read: ['Uuid', 'Login', 'IsActive', 'CreatedAt', 'LastLoginAt', 'DeletedAt'] } }],
        },
        moderator: {
          // The last three cover users' own user role: a target that holds more than the moderator is refused.
          grants: ['users:read', 'users:update', 'users:delete', 'users:credentials', 'user:read', 'user:update', 'user.metadata:*'],
        },
        'user-admin': {
          extends: ['moderator'],
          grants: ['users:create', 'authz:assignments.manage'],
        },
      },
    },
    admin: {
      guard: {
        preventSelfLockout: true,
        preventLastPrivilegedRemoval: true,
        privilegedPermission: 'users:update',
      },
    },
  },
  authn: {
    freshAuth: { maxAgeSeconds: 120 },
  },
  users: {
    http: {
      rateLimit: {
        security: { limit: 20, windowSeconds: 600 },
        list: { limit: 60, windowSeconds: 60, headers: true },
      },
    },
  },
};

export default config;
```

4. Build the screen from what the caller may do. `POST /user/access/checks` answers a batch of checks for the caller. `id: '*'` asks about the type, so `true` means a grant on every user, which is what the list and lifecycle routes need. `context.field` asks whether one field is readable, so the client knows which columns to draw.

```ts sample
type Api = (path: string, init?: RequestInit) => Promise<Response>;

export interface AdminCapabilities {
  list: boolean;
  seeEmail: boolean;
  suspend: boolean;
  unsuspend: boolean;
  create: boolean;
}

const EVERY_USER = { type: 'users', id: '*' };

export async function adminCapabilities(api: Api): Promise<AdminCapabilities> {
  const checks = [
    { object: EVERY_USER, permission: 'users:read' },
    { object: EVERY_USER, permission: 'users:read', context: { field: 'Email', fieldMode: 'read' } },
    { object: EVERY_USER, permission: 'users:delete' },
    { object: EVERY_USER, permission: 'users:update' },
    { object: EVERY_USER, permission: 'users:create' },
  ];

  const res = await api('/user/access/checks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ checks }),
  });
  const { results } = (await res.json()) as { results: boolean[] };
  const allowed = (i: number) => results[i] === true;

  return { list: allowed(0), seeEmail: allowed(1), suspend: allowed(2), unsuspend: allowed(3), create: allowed(4) };
}
```

## How it works

- `@Access('users:<action>')` decides the permission on the type `users` first; `401` without a principal, `403` without a grant. Routes that address one user decide a conditional grant again on the row.
- The read routes carry `@Access('users:read', { fields: 'filter' })`. authz-http's `AuthzFieldsMiddleware` keeps only the fields the decision reads, minus `authz.fields.neverRead` (default `['Password']`). See [Field filters](../../authz-http/06-field-filters.md).
- Delete, deactivate, ban and the session routes then run authn's `authn.admin.credentials` action. users' `AuthzCredentialAdminRule` asks `users:credentials`, refuses the caller's own account and accounts holding a protected role, and refuses a target that holds more than the caller (`escalation`).
- The users action inside asks the [account guard](../08-account-guard.md): nobody disables their own account, and the last account holding `privilegedPermission` stays in service.
- Role changes run through `AuthzAdmin` as the caller, which refuses roles that grant more than the caller holds.
- The rate limits count per principal and run after `@Access`, so refused requests are not counted; see [Rate limits](../12-rate-limits.md).

## Variations

- **Hide one field and keep the rest.** `{ permission: 'users:read', fields: { hide: ['Email'] } }` gives every field except `Email` on every read route of `/users`, `GET /users/profile/:login` included; it equals `fields: { read: ['*', '!Email'], write: ['*', '!Email'] }`.
- **Ask about one row.** `{ object: { type: 'users', id: uuid }, permission: 'users:update' }` answers for that user, for a "self" or other conditional grant.
- **Protect a break-glass account.** Register your own credential admin rule that refuses it: [`CredentialAdminRule`: protect a break-glass account](../11-host-services.md#credentialadminrule-protect-a-break-glass-account).
- **Change the guard's rules.** Extend or replace `AccountGuard` and `AccountStanding`: [Account guard](../08-account-guard.md).
- **Refuse an action for your own reasons.** A `users.ban` or `users.delete` hook answers `403 action_refused` with your `code`: [Add your own rules to account actions](../../users/recipes/05-add-rules-to-account-actions.md).

## Pitfalls

- **A field set limits the filter and the sort of the list too.** A support agent who may not read `Email` gets `400` for a filter or an `order` on it. The search of [the admin user screen](01-build-an-admin-user-screen.md) names `Email` and `user:niceName`: for a role that does not read them, search by `Login` only (`seeEmail` of step 4 tells the client). To let staff filter by role or by nice name, add `Role` or `Metadata.Value` to the read fields.
- **One plain grant undoes the field set.** The fields of unconditional grants are unioned: a person holding `support` and any role with a plain `users:read` (users' `admin.users`, `users:*`) reads every field.
- **Ban and delete share a permission.** `users:delete` covers ban, deactivate, delete and restore; there is no finer grant. Give it only to people trusted with all four.
- **`users:delete` alone answers `403 forbidden`.** The credential admin rule wants `users:credentials` too.
- **`users:update` is more than unban.** It also edits login and email (with `users:credentials` on another account) and, with `authz:assignments.manage`, roles.
- **The check for a button is not the whole decision.** `users:delete` on the type can be `true` while the route still refuses the target (`protected_role`, `escalation`, the account guard). Show the refusal's `error` to the operator.
- **Turning a guard switch off removes the lockout protection.** With `preventLastPrivilegedRemoval: false` an administrator can take the last admin out of service.

## See also

- [Setup and access](../01-setup-and-access.md)
- [Account guard](../08-account-guard.md)
- [Host services](../11-host-services.md)
- [Client access API](../../authz-http/07-client-access-api.md)
- [Decide on the row and filter its fields](../../authz/recipes/02-decide-on-the-row.md)
- [Build an admin user screen on the shipped routes](01-build-an-admin-user-screen.md)
