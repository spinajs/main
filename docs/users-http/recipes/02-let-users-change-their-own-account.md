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
4. Change the email or login with `PATCH /users/<own uuid>`. A login changes at once. A new email is only asked for: the answer is `{ EmailPending }`, the new address gets a link, and the account keeps its current email until that link is opened. Ask for the current password in the form and send it as `reauthPassword`: an identity change needs a login within `authn.freshAuth.maxAgeSeconds` (default 300 s) or the password.
5. A user enrolled in an MFA step confirms a new email with the second factor as well. On `403 fresh_mfa_required` ask for the code, send it to [`POST /auth/mfa/step-up`](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfastep-up) and send the change again. A mailed code or a security key needs its [challenge](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfachallenge) first.
6. Map the other answers to the form: `400` is an invalid or reserved value, `409` is a login already in use, `401` is a wrong password, `429` means too many email change requests (`Retry-After` has the seconds).
7. Serve the page at `authn.local.verify.url`. It reads the secret from the link and sends `POST /auth/verify { secret }`: that moves the account to the new address. It is the page that already confirms addresses, so you may have it.

```ts sample
type Api = (path: string, init?: RequestInit) => Promise<Response>;

export interface MyAccount {
  uuid: string;
  login: string;
  email: string;
  displayName: string | null;
}

export type SaveResult = { ok: true; emailPending?: string } | { ok: false; field?: 'Email' | 'Login' | 'password' | 'code'; reason: string };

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
    // An own new email comes back as pending; a login change alone has no body.
    const { EmailPending } = (await res.json().catch(() => ({}))) as { EmailPending?: string };
    return EmailPending ? { ok: true, emailPending: EmailPending } : { ok: true };
  }

  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    message?: string;
  };

  if (body.error === 'fresh_mfa_required') {
    return { ok: false, field: 'code', reason: 'second factor needed' };
  }

  switch (res.status) {
    case 401:
      return { ok: false, field: 'password', reason: 'wrong password' };
    case 409:
      // Only a login: a taken email is never reported to the caller.
      return { ok: false, field: 'Login', reason: 'already in use' };
    case 429:
      return { ok: false, field: 'Email', reason: `too many requests, try again in ${res.headers.get('retry-after') ?? '60'} s` };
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
  participant F as FreshAuthentication
  participant H as users' action hooks
  participant M as New mailbox
  B->>A: PATCH /users/:uuid { Email, reauthPassword }
  A->>A: users:update on type users, residual self
  A->>U: call
  U->>U: load the row, decide users:update on it
  U->>F: a new Email of an enrolled user: recent second factor
  U->>F: fresh authentication (recent login or password)
  U->>H: requestEmailChange(target, Email): users.email.change
  U->>M: confirmation link
  U->>H: updateUser(target, { Login }): users.update
  U-->>B: 200 { EmailPending }
  M->>B: the user opens the link
  B->>U: POST /auth/verify { secret } (authn-http)
  Note over U: Email moves, already verified
```

## How it works

- `@Access('users:update')` admits the conditional grant at the type with the residual `self`. The handler loads the addressed row as `SYSTEM` and decides `users:update` on it as the caller: another user's uuid answers `403`. See [Setup and access](../01-setup-and-access.md#how-it-works).
- A changed `Email` or `Login` asks for authn-http's fresh authentication inside the handler, and a new `Email` of a user enrolled in an MFA step a recent second factor before it. On the caller's own account the credential admin rule is not asked; it is asked only when an administrator changes another account.
- `requestEmailChange()` of `@spinajs/users` keeps the new address pending and runs the `users.email.change` hooks; [User administration](../06-user-administration.md#own-email-change-waits-for-confirmation) has the details. `updateUser()` writes the login, so the `users.update` [action hooks](../../users/04-action-hooks.md) run and `UserChanged` is emitted. A hook refusal answers `403 { error: 'action_refused', code }` and nothing is written.
- The metadata routes limit every query to the caller's rows and decide `user.metadata:<action>` per entry; reserved keys answer `400` on write. See [User metadata routes](../04-user-metadata-routes.md).

## Variations

- **Refuse disposable addresses.** users' `EmailDomainHook` checks `users.email.change` (`users.emailDomains.apply.emailChange`, on by default) once `emailVerification.enabled` is true. The route answers `403` with the hook's `code`: [Email domains](../../users/19-email-domains.md).
- **Your own rule on the change.** A `users.email.change` hook can refuse an address or a change too soon after the last one, a `users.update` hook a login pattern: [Add your own rules to account actions](../../users/recipes/05-add-rules-to-account-actions.md).
- **Show the pending address.** The answer of the change carries it. `GET /user` does not, and the metadata routes hide the key, so keep it in the page's state or store your own note of it.
- **More profile values.** Any key outside the reserved prefixes works the same way: `user:phone`, `app:theme`. Use your own prefix for application keys.
- **Return the display name from `GET /user`.** Override `UserController.refresh()`: [Controller overrides](../10-controller-overrides.md#usercontroller-answer-get-user-in-your-applications-shape).
- **Let users end their own sessions.** authn-http serves `GET /user/sessions` and `DELETE /user/sessions/:handle`: [Session management routes](../../authn-http/09-session-management-routes.md).

## Pitfalls

- **The address changes only after confirmation.** Until the link is opened, the login mails and password resets go to the current address. A password change or reset cancels the pending change. A taken address looks the same to the caller, so write "we mailed a link if the address can be used", not "your email was changed".
- **The grant also reaches `Role`.** `PATCH /users/:uuid` accepts `Role` from the same caller. `AuthzAdmin` decides it as the caller, so a user without `authz:assignments.manage` gets `403` and nothing changes. Do not give the `user` role assignment rights.
- **No self-service account closure here.** Even a `self` grant on `users:delete` does not let a user delete their own account: the credential admin rule refuses the caller's own account on `DELETE /users/:uuid`.
- **API tokens cannot change the identity.** Fresh authentication answers `403 session_required` to a token, key or signature caller; the change needs a browser session.
- **`GET /user` hides the uuid.** The `user` role reads `Email` and `Login` only. Take the uuid from `GET /user/access`, not from the record.

## See also

- [Own account routes](../03-own-account.md)
- [User metadata routes](../04-user-metadata-routes.md)
- [User administration](../06-user-administration.md#update-patch-usersuuid)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md)
- [Store your own data on a user](../../users/recipes/03-store-your-own-data-on-a-user.md)
