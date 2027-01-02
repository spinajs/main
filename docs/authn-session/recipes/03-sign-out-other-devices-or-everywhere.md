# Sign a user out on other devices or everywhere

Sessions live on the server, so ending one is a delete: the next request with that cookie is anonymous, on every instance that shares the store. End one session, every other session of the user, or every session including impersonations, and show the user the list of devices they are signed in on.

## When to use

- After an email change or another security event, the user's other devices must sign in again.
- A fraud check or a support agent must lock an account out on every device at once.
- An account page lists the devices a user is signed in on and lets them end one.

## What you need

- Packages: `@spinajs/authn-session` with a shared store ([Keep sessions in a shared store](01-keep-sessions-in-a-shared-store.md)); `@spinajs/authn-http` for the routes and the route arguments.
- The caller's restored session, from `req.storage.AuthnSession` (the `@AuthnSession()` route argument gives its handle).

## Steps

1. Use the routes `@spinajs/authn-http` already serves for the user's own sessions. They check the owner, refuse impersonators and audit every revocation:

| Route | Calls | Effect |
| --- | --- | --- |
| `POST /auth/logout` | `revoke(handle)` | Ends the current session and clears the cookie |
| `GET /user/sessions` | `list(identity, { current })` | The device list |
| `DELETE /user/sessions/:handle` | `revokeHandle(identity, handle)` | Ends one listed session; 404 for a handle that is not the caller's |
| `DELETE /user/sessions` | `revokeAll(identity, { except: current })` | "Sign out on all other devices" |

2. From your own code, call the `SessionIssuer`. Pass `except` to keep the session that made the request, and `includeImpersonations` when the identity may no longer act at all:

```ts sample
import '@spinajs/authn-session';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { Session } from '@spinajs/authn/contracts';

/** After the user changed their email: every other device signs in again, this one stays. */
export async function afterEmailChange(current: Session): Promise<number> {
  const sessions = await DI.resolve(SessionIssuer);
  return sessions.revokeAll(current.identity, { except: current.handle });
}

/** Fraud check: ends every session of the user and every impersonation the user runs. */
export async function lockOut(userUuid: string): Promise<number> {
  const sessions = await DI.resolve(SessionIssuer);
  return sessions.revokeAll({ type: 'user', id: userUuid }, { includeImpersonations: true });
}

/** The account page's device list; `current` marks the row of this request. */
export async function devicesOf(current: Session) {
  const sessions = await DI.resolve(SessionIssuer);
  const rows = await sessions.list(current.identity, { current: current.handle });
  return rows.map((row) => ({ handle: row.handle, lastSeenAt: row.lastSeenAt, device: row.userAgent ?? 'unknown device', thisDevice: row.current === true }));
}

/** Ends one device picked from the list; a handle of another user's session answers false. */
export async function endDevice(current: Session, handle: string): Promise<boolean> {
  const sessions = await DI.resolve(SessionIssuer);
  return sessions.revokeHandle(current.identity, handle);
}
```

3. Answer the counts as you need them: `revokeAll` returns the number of live sessions it ended, `revoke` and `revokeHandle` answer `true` only when this call ended the session.

## How it works

- `revoke` hashes the raw id and deletes the store row. Of parallel revokes of one session, exactly one gets `true`.
- `revokeAll` deletes every row whose subject is the identity; with `includeImpersonations: true` also every row in which the identity impersonates someone, because stores index the impersonator.
- `list` shows active sessions only, with `createdAt`, `lastSeenAt` and, when the login stored them, `ip` and `userAgent`. Each row carries a handle: a one-way hash of the storage key that is safe to show, log and put in a URL, and cannot be turned back into a cookie.
- `revokeHandle` looks the handle up among the identity's own sessions, so a handle alone never ends someone else's session.
- A revocation that lands while another request rotates or writes the same session stays in force.

See [Revocation and the session list](../02-revocation-and-session-list.md) for each call step by step.

## Variations

- **Ban, deactivate or delete an account.** `ban`, `deactivate` and `deleteUser` of `@spinajs/users` already call `revokeAll` with `includeImpersonations: true`. See [Suspend, ban and delete accounts](../../users/recipes/02-suspend-ban-and-delete-accounts.md).
- **Password change and reset.** `@spinajs/authn-local` ends the sessions itself: a change keeps the current session under a new id, a reset ends all of them. See [Change and set](../../authn-local/05-change-and-set.md) and [Reset and invite](../../authn-local/06-reset-and-invite.md).
- **Logout from the identity provider.** For an OIDC login with an IdP session id, `revokeByExternal(provider, sid)` ends every session issued from that IdP session. `@spinajs/authn-oidc` calls it from its [back-channel logout route](../../authn-oidc/11-backchannel-logout.md).
- **An admin ends another user's sessions.** `@spinajs/users-http` serves the admin routes; see [Account lifecycle and sessions](../../users-http/07-lifecycle-and-sessions.md).

## Pitfalls

- **No audit from the issuer.** `SessionIssuer` records nothing. The `@spinajs/authn-http` routes audit `session.revoke`; when your own code ends sessions for a security reason, record it yourself.
- **The browser keeps the cookie.** A revoked session's cookie finds nothing on the next request, but the browser still sends it. To clear it in the response, send `clear()` of the service `SessionCookies` of `@spinajs/authn-http`, as its logout route does.
- **Forgetting `includeImpersonations`.** Without it, a banned support agent keeps acting through an impersonation they started.
- **Deleting a user row first.** Sessions reference the user by `{ type, id }`, not by a foreign key. Call `revokeAll` before you delete the user, or the rows stay.
- **`MemorySessionStore` revokes in one process only.** Behind a load balancer the other instances keep the session. Use a shared store.
- **Calling the store with a raw id.** Stores key rows by the hash of the id; `store.delete(rawId)` deletes nothing. Go through the issuer.

## See also

- [Revocation and the session list](../02-revocation-and-session-list.md)
- [Session management routes](../../authn-http/09-session-management-routes.md)
- [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md)
- [Protect a sensitive action](../../authn/recipes/07-protect-a-sensitive-action.md): require a fresh login before the email change
- [Keep your own data on the session](04-keep-your-own-data-on-the-session.md)
