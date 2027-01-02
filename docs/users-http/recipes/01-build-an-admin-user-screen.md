# Build an admin user screen on the shipped routes

An admin screen needs a searchable, paged user list, a role picker, invites, role edits, suspensions and a recycle bin. users-http already serves all of it under `/users`: install the package, grant an administrator role, and write only the client.

## When to use

- A back office needs a "Users" page without writing your own controllers.
- Support or HR staff search accounts, invite people, change their roles and suspend or close accounts.
- Deleted accounts must be restorable for a while.

## What you need

- Packages: `@spinajs/users-http` (it depends on `@spinajs/users`, `@spinajs/authz-http` and `@spinajs/authn-http`), and a session issuer such as `@spinajs/authn-session` for the admin's login.
- An administrator role with `users:*` grants; see [Setup and access](../01-setup-and-access.md).
- A client helper that sends the session cookie. Below it is `Api`, a `fetch` wrapper with the base URL.

## Steps

1. Give the administrators a role. `users:credentials` is what delete, deactivate, ban and the session routes ask through the credential admin rule; `authz:assignments.manage` lets the role change other users' roles, since role changes run through `AuthzAdmin` as the caller. `user:read`, `user:update` and `user.metadata:*` are what users' `user` role holds on its own rows; without all three the administrator cannot grant `user`, and the credential admin rule answers `403 escalation` for every holder of it. No package declares `authz:assignments.manage`, so your app does. The shipped `admin` role leaves it out on purpose; see [Shipped roles](../../users/11-authz-resources-and-relations.md#shipped-roles-authzrbacroles).

```ts sample
const config = {
  authz: {
    permissions: { 'authz:assignments.manage': {} },
    rbac: {
      roles: {
        'user-admin': {
          grants: ['users:read', 'users:create', 'users:update', 'users:delete', 'users:credentials', 'user:read', 'user:update', 'user.metadata:*', 'authz:assignments.manage'],
        },
      },
    },
  },
};

export default config;
```

2. List and search. `GET /users` takes three JSON query arguments: `filter`, `order` and `pagination` (`limit` is capped at `100`). The total of the filtered list is in the `X-Total-Count` header, and the `Link` header holds the other pages (only the next one for a long filter). Any `DeletedAt` condition in the filter also lists soft-deleted accounts, which gives the recycle bin.

```ts sample
type Api = (path: string, init?: RequestInit) => Promise<Response>;

export interface AdminUserRow {
  Uuid: string;
  Login: string;
  Email: string;
  IsActive: boolean;
  CreatedAt: string;
  LastLoginAt: string | null;
  DeletedAt: string | null;
}

export interface UserSearch {
  text?: string;
  role?: string;
  recycleBin?: boolean;
  sortBy?: 'Login' | 'Email' | 'CreatedAt' | 'LastLoginAt';
  ascending?: boolean;
  page?: number;
  pageSize?: number;
}

type FilterEntry = { Column: string; Operator: string; Value?: unknown } | { op: 'and' | 'or'; filters: FilterEntry[] };

export async function searchUsers(api: Api, search: UserSearch): Promise<{ rows: AdminUserRow[]; total: number }> {
  const filters: FilterEntry[] = [];
  if (search.text) {
    filters.push({
      op: 'or',
      filters: [
        { Column: 'Login', Operator: 'like', Value: search.text },
        { Column: 'Email', Operator: 'like', Value: search.text },
        { Column: 'user:niceName', Operator: 'like', Value: search.text },
      ],
    });
  }
  if (search.role) {
    filters.push({ Column: 'Role', Operator: 'eq', Value: search.role });
  }
  if (search.recycleBin) {
    filters.push({ Column: 'DeletedAt', Operator: 'notnull' });
  }

  const query = new URLSearchParams({
    order: JSON.stringify({ column: search.sortBy ?? 'CreatedAt', order: search.ascending ? 'ASC' : 'DESC' }),
    pagination: JSON.stringify({ page: search.page ?? 0, limit: search.pageSize ?? 25 }),
  });
  if (filters.length > 0) {
    query.set('filter', JSON.stringify({ op: 'and', filters }));
  }

  const res = await api(`/users?${query.toString()}`);
  if (!res.ok) {
    throw new Error(`user list refused: ${res.status}`);
  }
  return { rows: (await res.json()) as AdminUserRow[], total: Number(res.headers.get('X-Total-Count')) };
}
```

3. Fill the role picker from `GET /users/roles`. It lists only the roles the signed-in administrator may grant, so the picker never offers a role the create or update route would refuse.
4. Invite with `POST /users` (`Login`, `Email`, `Role`). The account is created inactive and the owner gets a mail to set a password. Handle `409` and `Incomplete.resendInvite` as in [Create an account and handle an incomplete invite](../06-user-administration.md#create-an-account-and-handle-an-incomplete-invite). "Resend invite" is `POST /users/:uuid/invite`, which answers a [link](../06-user-administration.md#invitation-link-post-usersuuidinvite) to pass on, and mails it with `{ "mail": true }`. Offer it for a mail that got lost or a link that expired, not right after `POST /users`: the invitation mail still in the queue would void the link.
5. Edit roles with `PATCH /users/:uuid`. `Role` **replaces** the account's GLOBAL roles, so send the full list.
6. Wire the account actions. Delete, deactivate, ban and the invitation link need fresh authentication: a login within `authn.freshAuth.maxAgeSeconds` (default 300 s), or the administrator's password in `reauthPassword`. Ask for it only when the route answers `403 fresh_auth_required`. Activate, unban and restore give access back and need no password.

```ts sample
type Api = (path: string, init?: RequestInit) => Promise<Response>;

type AskPassword = () => Promise<string>;

async function call(api: Api, method: string, path: string, body?: object): Promise<Response> {
  return api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
}

/** Sends the request; on `403 fresh_auth_required` asks the administrator for the password and sends it once more. */
async function withFreshAuth(api: Api, ask: AskPassword, method: string, path: string, body: object = {}): Promise<Response> {
  const first = await call(api, method, path, body);
  if (first.status !== 403) {
    return first;
  }
  const refusal = (await first.clone().json()) as { error?: string };
  if (refusal.error !== 'fresh_auth_required') {
    return first;
  }
  return call(api, method, path, { ...body, reauthPassword: await ask() });
}

export class UserAdminActions {
  constructor(
    private readonly api: Api,
    private readonly askPassword: AskPassword,
  ) {}

  public async assignableRoles(): Promise<string[]> {
    return (await (await this.api('/users/roles')).json()) as string[];
  }

  public setRoles(uuid: string, roles: string[]): Promise<Response> {
    return call(this.api, 'PATCH', `/users/${uuid}`, { Role: roles });
  }

  public suspend(uuid: string, reason: string, days: number): Promise<Response> {
    return withFreshAuth(this.api, this.askPassword, 'POST', `/users/security/ban/${uuid}`, { reason, duration: days * 24 * 3600 });
  }

  public liftSuspension(uuid: string): Promise<Response> {
    return call(this.api, 'POST', `/users/security/unban/${uuid}`);
  }

  public switchOff(uuid: string): Promise<Response> {
    return withFreshAuth(this.api, this.askPassword, 'POST', `/users/security/deactivate/${uuid}`);
  }

  public switchOn(uuid: string): Promise<Response> {
    return call(this.api, 'POST', `/users/security/activate/${uuid}`);
  }

  public moveToRecycleBin(uuid: string): Promise<Response> {
    return withFreshAuth(this.api, this.askPassword, 'DELETE', `/users/${uuid}`);
  }

  public restore(uuid: string): Promise<Response> {
    return call(this.api, 'PATCH', `/users/${uuid}/restore`);
  }
}
```

7. Show refusals by their `error` field. Besides `fresh_auth_required`, a `403` names who refused:
   - `fresh_mfa_required`, only under `authn.freshAuth.requireMfa`: ask for the second factor, send it to `POST /auth/mfa/step-up` and retry;
   - `forbidden`, `protected_role`, `escalation`: the credential admin rule, or `AuthzAdmin` on a role change;
   - `self_lockout`, `last_holder`: `AuthzAdmin`'s guard on a role change;
   - `action_refused` with a `code`: a `users.*` hook, or on a role change an `authz.admin.command` or `authz.admin.batch` hook, yours included.

   The account guard (your own account, the last privileged account) answers a plain `403` with the reason as the message.

## How it works

- Every route sits on `@Access('users:<action>')`. The list, create, restore and the four lifecycle routes need the grant on every user; the single-user routes also accept a conditional grant, decided on the row. See [Setup and access](../01-setup-and-access.md#how-it-works).
- The list runs as `SYSTEM` after that check, joins the `user:niceName` metadata value and filters on the columns in [List: filtering, sorting, paging](../06-user-administration.md#list-filtering-sorting-paging).
- Create and role edits run through `AuthzAdmin` with the administrator as actor: a dry run refuses escalation, unknown roles and the last holder before anything is written.
- Delete, deactivate and ban run inside authn's `authn.admin.credentials` action, so users' `AuthzCredentialAdminRule` decides first, then the [account guard](../08-account-guard.md) and your `users.*` hooks. Each ends every session of the account.
- Delete is a soft delete (`DeletedAt`). `PATCH /users/:uuid/restore` clears it and leaves `IsActive` as it was.

## Variations

- **Show and end one user's sessions.** `GET /users/security/sessions/:uuid` lists handles with `Ip`, `UserAgent` and `LastSeen`; `DELETE /users/security/sessions/:uuid/:handle` ends one: [Account lifecycle and sessions](../07-lifecycle-and-sessions.md).
- **A details panel with your own data.** `GET /users/profile/:login` answers what the configured `UserProfileProvider` builds: [Admin profile route](../09-admin-profile.md).
- **Edit a user's metadata.** `/user/:uuid/metadata` serves CRUD of another user's metadata for an unconditional `user.metadata:*` grant: [User metadata routes](../04-user-metadata-routes.md).
- **Load metadata with the list.** Add `include=Metadata` to `GET /users` or `GET /users/:uuid`.

## Pitfalls

- **Sending one role removes the others.** `{ Role: 'reports' }` leaves the account with `reports` only. Send the current list plus the new role.
- **An administrator cannot demote someone above them.** `PATCH /users/:uuid` refuses to take away a role the administrator could not grant. The assignment routes of `@spinajs/authz-http-admin` refuse the same; see [Admin guard](../../authz-rbac/09-admin-guard.md).
- **A conditional grant cannot list.** `{ permission: 'users:read', relation: 'self' }` answers `403` on `GET /users`, whatever the filter.
- **Nobody manages their own account here.** The credential admin rule refuses the caller's own account on delete, deactivate, ban, the invitation link and the session routes. A person ends their own sessions through authn-http's `/user/sessions`.
- **Restore is not activate.** A restored account that was deactivated stays inactive; call activate as well.
- **Retrying an incomplete invite answers `409`.** The account exists; offer "resend invite" (`POST /users/:uuid/invite`) instead.

## See also

- [User administration](../06-user-administration.md)
- [Account lifecycle and sessions](../07-lifecycle-and-sessions.md)
- [Rate limits](../12-rate-limits.md)
- [Create user accounts and invite people](../../users/recipes/01-create-and-invite-users.md)
- [Suspend, ban and delete accounts](../../users/recipes/02-suspend-ban-and-delete-accounts.md)
- [Protect the admin routes and limit the fields each role sees](03-protect-admin-routes-and-limit-fields.md)
