# Let users change their own email, login and display name

A "My account" page lets a person rename themselves and move their account to a new email address. users-http serves both: the display name through the metadata routes the shipped `user` role already reaches, the email and login through `PATCH /users/:uuid` once you grant `users:update` on the user's own row.

## When to use

- Users edit their display name, phone or other profile values themselves.
- Users change the email address or login of their own account, not through support.

## What you need

- Packages: `@spinajs/users-http`, a session login (`@spinajs/authn-session`).
- Users holding users' shipped `user` role. Give it to new accounts with `authz.rbac.defaultRoles`; see [Default roles](../../users/12-default-roles.md).
- `GET /user/access` of `@spinajs/authz-http` (mounted by its config fragment), to learn the caller's uuid.

## Steps

1. Add a conditional grant to the `user` role. users' fragment concatenates the `grants` lists, so this adds to the shipped grants and removes none.

```ts sample
const config = {
  authz: {
    rbac: {
      roles: {
        user: {
          grants: [{ permission: 'users:update', relation: 'self' }],
        },
      },
    },
  },
};

export default config;
```

2. Read the account. `GET /user` answers the caller's record cut to the fields the `user` role reads (`Email`, `Login`). The uuid the update route needs is the principal id in `GET /user/access`.
3. Save the display name with `POST /user/metadata` (an upsert by `Key`). The `user` role holds `user.metadata:*` on its own entries, so this works without new grants.
4. Change the email or login with `PATCH /users/<own uuid>`. Ask for the current password in the form and send it as `reauthPassword`: an identity change needs a login within `authn.freshAuth.maxAgeSeconds` (default 300 s) or the password.
5. Map the answers to the form: `400` is an invalid or reserved value, `409` names the field already in use in `parameter`, `401` is a wrong password.

```ts sample
type Api = (path: string, init?: RequestInit) => Promise<Response>;

export interface MyAccount {
  uuid: string;
  login: string;
  email: string;
  displayName: string | null;
}

export type SaveResult = { ok: true } | { ok: false; field?: 'Email' | 'Login' | 'password'; reason: string };

const json = (method: string, body: object): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export async function loadMyAccount(api: Api): Promise<MyAccount> {
  const access = (await (await api('/user/access')).json()) as { principal: { type: string; id: string } };
  const me = (await (await api('/user')).json()) as { Login: string; Email: string };
  const name = await api('/user/metadata/user:niceName');
  const displayName = name.ok ? ((await name.json()) as { Value: string | null }).Value : null;

  return { uuid: access.principal.id, login: me.Login, email: me.Email, displayName };
}

export async function saveDisplayName(api: Api, displayName: string): Promise<boolean> {
  const res = await api('/user/metadata', json('POST', { Key: 'user:niceName', Value: displayName, Type: 'string' }));
  return res.ok;
}

export async function changeIdentity(api: Api, uuid: string, change: { Email?: string; Login?: string }, password: string): Promise<SaveResult> {
  const res = await api(`/users/${uuid}`, json('PATCH', { ...change, reauthPassword: password }));
  if (res.ok) {
    return { ok: true };
  }

  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    message?: string;
    parameter?: Array<{ instancePath?: string; params?: { field?: string } }>;
  };

  switch (res.status) {
    case 401:
      return { ok: false, field: 'password', reason: 'wrong password' };
    case 409: {
      const field = body.parameter?.[0]?.params?.field;
      return { ok: false, field: field === 'Login' ? 'Login' : 'Email', reason: 'already in use' };
    }
    case 400:
      return { ok: false, reason: body.message ?? 'invalid value' };
    default:
      // 403: fresh_auth_required, session_required (API token caller), impersonating, or action_refused with a hook's code.
      return { ok: false, reason: body.code ?? body.error ?? `refused (${res.status})` };
  }
}
```

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as @Access
  participant U as Users controller
  participant F as FreshAuth
  participant H as users.update hooks
  B->>A: PATCH /users/:uuid { Email, reauthPassword }
  A->>A: users:update on type users, residual self
  A->>U: call
  U->>U: load the row, decide users:update on it
  U->>F: fresh authentication (recent login or password)
  U->>U: assertUserUnique (409 when taken)
  U->>H: updateUser(target, { Login, Email })
  U-->>B: 200
```

## How it works

- `@Access('users:update')` admits the conditional grant at the type with the residual `self`. The handler loads the addressed row as `SYSTEM` and decides `users:update` on it as the caller: another user's uuid answers `403`. See [Setup and access](../01-setup-and-access.md#how-it-works).
- A changed `Email` or `Login` asks authn-http's `FreshAuth` inside the handler. On the caller's own account the credential admin rule is not asked; it is asked only when an administrator changes another account.
- `updateUser()` of `@spinajs/users` writes the row, so the `users.update` [action hooks](../../users/04-action-hooks.md) run and `UserChanged` is emitted. A hook refusal answers `403 { error: 'action_refused', code }` and nothing is written.
- The metadata routes limit every query to the caller's rows and decide `user.metadata:<action>` per entry; reserved keys answer `400` on write. See [User metadata routes](../04-user-metadata-routes.md).

## Variations

- **Refuse disposable addresses.** users' `EmailDomainHook` checks `users.update` when `Email` changes (`users.emailDomains.apply.emailChange`, on by default) once `emailVerification.enabled` is true. The route answers `403` with the hook's `code`: [Email domains](../../users/19-email-domains.md).
- **Your own rule on the change.** A `users.update` hook can refuse a domain, a login pattern or a change too soon after the last one: [Add your own rules to account actions](../../users/recipes/05-add-rules-to-account-actions.md).
- **More profile values.** Any key outside the reserved prefixes works the same way: `user:phone`, `app:theme`. Use your own prefix for application keys.
- **Return the display name from `GET /user`.** Override `UserController.refresh()`: [Controller overrides](../10-controller-overrides.md#usercontroller-answer-get-user-in-your-applications-shape).
- **Let users end their own sessions.** authn-http serves `GET /user/sessions` and `DELETE /user/sessions/:handle`: [Session management routes](../../authn-http/09-session-management-routes.md).

## Pitfalls

- **The new address is not proven before the change.** The route stores it at once, clears the verified mark, voids the links mailed to the old address and tells the old address. It mails the new address a verify link only when the old one was verified or `authn.login.requireVerifiedAddress` is on. A password reset then goes to the new address, which is why fresh authentication is required. Add a `users.update` hook when the address must be proven first.
- **The grant also reaches `Role`.** `PATCH /users/:uuid` accepts `Role` from the same caller. `AuthzAdmin` decides it as the caller, so a user without `authz:assignments.manage` gets `403` and nothing changes. Do not give the `user` role assignment rights.
- **No self-service account closure here.** Even a `self` grant on `users:delete` does not let a user delete their own account: the credential admin rule refuses the caller's own account on `DELETE /users/:uuid`.
- **API tokens cannot change the identity.** `FreshAuth` answers `403 session_required` to a token, key or signature caller; the change needs a browser session.
- **`GET /user` hides the uuid.** The `user` role reads `Email` and `Login` only. Take the uuid from `GET /user/access`, not from the record.

## See also

- [Own account routes](../03-own-account.md)
- [User metadata routes](../04-user-metadata-routes.md)
- [User administration](../06-user-administration.md#update-patch-usersuuid)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
- [Store your own data on a user](../../users/recipes/03-store-your-own-data-on-a-user.md)
