# Active role routes

`AuthnActiveRoleController` lets a session narrow its principal to one role the user holds, for example to act as `editor` instead of `admin`. The role becomes `ceiling.roles` of every later principal of that session, so [`@spinajs/authz`](../authz/README.md) grants at most what that role grants. The group is on while a `RoleSource` (`RbacRoleSource` of [`@spinajs/users`](../users/14-role-switch-and-access-response.md)) and a `PrincipalFactory` are registered; otherwise every route answers 404.

## How it works

1. While no `RoleSource` or no `PrincipalFactory` is registered, the controller is not mounted, and its routes answer as a path no route serves (see [Route groups](07-route-groups.md#how-it-works)).
2. `POST /auth/active-role` reads `role`, a non-empty string of at most 256 characters. Otherwise 400 `invalid_role`; any other key than `role` and `password` 400 `invalid_field`.
3. `AuthnRoleSwitchService.switchTo()` of [`@spinajs/authn`](../authn/11-impersonation-and-active-role.md) does the rest. It asks `RoleSource.rolesOf()` for the roles of the session's identity **without** the current narrowing, so a narrowed session can switch back. A role not in the list: 403 `role_not_held`.
4. Unless the role entry has `requirePassword: false`, the request needs [fresh authentication](05-policies.md#fresh-authentication): a login within `authn.freshAuth.maxAgeSeconds`, or `password` in the body, checked by `FreshAuthCheck`. A wrong or throttled password: 401 login failure body without `Retry-After`.
5. `SessionIssuer.rotate()` gives the session a new id, then `SessionIssuer.set(handle, SessionKeys.ActiveRole.name, role)` stores the role.
6. The answer is the principal built by `PrincipalFactory` with `ceiling: { roles: [role] }`, extended with kind `role-switch`, plus `ActiveRole`, and the new session cookie.
7. On later requests `SessionPrincipalResolver` narrows the principal to `ceiling.roles = [ActiveRole]`.

A session can also start narrowed: once a login (the OIDC callback included) or an MFA completion has issued the active session, the before hooks on [`authn.session.start`](../authn/14-action-hooks.md#authnsessionstart) may set its ceiling, which is stored as `ActiveRole` before the login answer is built. `@spinajs/users` drives its `OrderedActiveRoleHook` with `authz.principals.roleSwitch.initial`.

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as AuthnActiveRoleController
  participant W as AuthnRoleSwitchService
  participant R as RoleSource
  participant S as SessionIssuer
  participant F as PrincipalFactory
  B->>C: POST /auth/active-role { role: "editor", password? }
  C->>W: switchTo(session, "editor", password, ctx)
  W->>F: principalOf(identity, facts, {})
  W->>R: rolesOf(principal)
  R-->>W: [{ role: "editor", requirePassword: true }, ...]
  W->>W: fresh authentication (recent login or password), authn.role.switch hooks
  W->>S: rotate(handle), set(new handle, SessionKeys.ActiveRole.name, "editor")
  W->>F: principalOf(identity, facts, { ceiling: { roles: ["editor"] } })
  W-->>C: the new session and its principal
  C-->>B: 200 { Identity, Authn, ActiveRole: "editor", ... } + Set-Cookie (new id)
```

## Routes

### `GET /auth/active-role`

| | |
| --- | --- |
| Policies | `[Authenticated, NoTokenAuthPolicy]` |
| 200 | `{ "ActiveRole": string \| null, "Roles": [{ "role": string, "requirePassword": boolean }] }`; `ActiveRole` is `null` before any switch or initial role (every held role applies) |
| 403 | `session_required`: not a session principal |

### `POST /auth/active-role`

| | |
| --- | --- |
| Policies | `[Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]` |
| Request body | `{ "role": string, "password"?: string }` |
| 200 | Principal summary plus extensions (kind `role-switch`) plus `"ActiveRole"`, `Set-Cookie` with the rotated session |
| 400 | `invalid_role`, `invalid_field` (any other key) |
| 401 | login failure body (wrong or throttled password), or `unauthenticated` when the session ended meanwhile |
| 403 | `role_not_held`, `fresh_auth_required`, `fresh_mfa_required`, `session_required`, `impersonating` |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.freshAuth.maxAgeSeconds` | `integer` | `300` | `>= 1` | How recent a login must be to switch to a `requirePassword` role without the password. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AuthnRoleSwitchService` | resolved per call | from `@spinajs/authn` | | See [`@spinajs/authn`: impersonation and active role](../authn/11-impersonation-and-active-role.md). |
| `RoleSource` | its registration switches the group on | `RbacRoleSource` (`@spinajs/users`) | your own | Extend `RoleSource` from `@spinajs/authn/contracts`, implement `rolesOf(principal)`, register `.as(RoleSource)`. See [`@spinajs/users`: role switch](../users/14-role-switch-and-access-response.md). |
| `PrincipalFactory` | the group is off without it | `UserPrincipalFactory` (`@spinajs/users`) | | See [`@spinajs/users`: principal factory](../users/09-principal-factory.md). |

## Important behaviour

- **The session id rotates** on every switch; the old cookie stops working.
- **Any value but `requirePassword: false` asks for fresh authentication.**
- **No switch while impersonating.** `GET` works for an impersonator, `POST` does not.
- The `ActiveRole` session value is read by `SessionPrincipalResolver` on every request.

## Related

- [Action hooks](23-action-hooks.md): `POST /auth/active-role` runs `authn.role.switch`; a refusal answers 403 `{ error: 'action_refused', code }` and keeps the role and the session id.
- [Principal resolvers](03-principal-resolvers.md): how the stored role narrows later principals.
- [`@spinajs/users`: role switch and access response](../users/14-role-switch-and-access-response.md): the shipped `RoleSource`.
- [`@spinajs/authz`](../authz/README.md): how `ceiling.roles` limits permissions.
