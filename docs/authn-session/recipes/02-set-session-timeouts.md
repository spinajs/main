# Set idle and absolute session timeouts

Decide how long a signed-in user stays signed in: a time after the last request (idle timeout), a time after login (absolute timeout), or both. You pick one of three strategies and two numbers in config; every store applies them on the server, so a copied cookie stops working when the session times out.

## When to use

- A security review asks for "log out after 15 idle minutes" or "no session longer than a working day".
- Shared terminals or kiosks must end every session at a fixed time after login.
- A background check of a session (a socket sweep, a stream that re-checks its caller) must not keep an idle user signed in.

## What you need

- Packages: `@spinajs/authn-session` and a store ([Keep sessions in a shared store](01-keep-sessions-in-a-shared-store.md)).
- The keys, all under `authn.session`:

| Key | Default | Unit | Meaning |
| --- | --- | --- | --- |
| `expiration.service` | `'SlidingCappedExpiration'` | | The strategy every store uses |
| `expiration.ttl` | `30` | minutes | Idle timeout of the sliding strategies; whole lifetime of `AbsoluteExpiration` |
| `expiration.maxLifetime` | `480` | minutes | Hard cap from login, read by `SlidingCappedExpiration` only |
| `touchThresholdSeconds` | `60` | seconds | How far the last-seen time or the deadline must move before a request writes the session |
| `pendingTtlSeconds` | `300` | seconds | How long a user has to enter the second factor after the password |

## Steps

1. Pick the strategy:

| Strategy | The session ends | Use it for |
| --- | --- | --- |
| `SlidingCappedExpiration` | after `ttl` idle minutes, or `maxLifetime` minutes after login, whichever comes first | User-facing apps (the default) |
| `SlidingExpiration` | after `ttl` idle minutes; activity keeps it alive without limit | Internal tools where a hard cap gets in the way |
| `AbsoluteExpiration` | `ttl` minutes after login; activity never extends it | Kiosks and shared terminals |

2. Set it in config. An admin back office with 15 idle minutes and at most 10 hours:

```js
// config/session.js
export default {
  authn: {
    session: {
      expiration: { service: 'SlidingCappedExpiration', ttl: 15, maxLifetime: 600 },
    },
  },
};
```

3. Run background checks of a session inside `peekingSessions()`. Every `restore` inside it checks the session without sliding its idle deadline or recording a last-seen time:

```ts sample
import '@spinajs/authn-session';
import { peekingSessions } from '@spinajs/authn-session';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';

/**
 * Ends an open report stream once its session is gone. `rawId` comes from the `@SessionId()` route argument;
 * never log it. The checks do not count as activity, so an idle user still times out.
 */
export function endStreamWithSession(rawId: string, endStream: () => void): () => void {
  const timer = setInterval(() => {
    void peekingSessions(async () => {
      const sessions = await DI.resolve(SessionIssuer);
      if ((await sessions.restore(rawId)) === null) {
        clearInterval(timer);
        endStream();
      }
    });
  }, 60_000);
  return () => clearInterval(timer);
}
```

## How it works

1. `issue` saves the new session; the store sets its first deadline from the strategy's `initial()`.
2. On each request `AuthnMiddleware` of `@spinajs/authn-http` calls `restore`. The issuer asks the strategy's `renew()` where the deadline would move. Only when the deadline or the last-seen time moves by `touchThresholdSeconds` does it call the store's `touch`; most requests write nothing.
3. The store answers `null` for a session past its deadline, so the request is anonymous. The browser cookie carries no `Max-Age`: the server alone decides.
4. `rotate` keeps `Creation` and the deadline, so a role switch never extends a session. `elevate` (the second factor passed) gives the session its first active deadline, still capped at login + `maxLifetime`.

```mermaid
sequenceDiagram
  participant B as Browser
  participant M as AuthnMiddleware
  participant I as DefaultSessionIssuer
  participant S as SessionProvider
  B->>M: GET /orders (cookie)
  M->>I: restore(rawId)
  I->>S: restore(sha256(rawId))
  S-->>I: row, or null past its deadline
  I->>I: renew() moves the deadline or last-seen by the threshold?
  I->>S: touch(row), only if it does
  I-->>M: Session, or null
```

See [Expiration strategies](../03-expiration-strategies.md) for every step, and [Issuing and restoring sessions](../01-issuing-and-restoring-sessions.md) for `peek` and `peekingSessions`.

## Variations

- **A kiosk that signs out after exactly 10 minutes:** `expiration: { service: 'AbsoluteExpiration', ttl: 10 }`.
- **Shorter timeouts in production only.** Put the expiration block in `config/session.prod.js`; development keeps the defaults. See [Use different values per environment](../../configuration/recipes/02-values-per-environment.md).
- **A deadline that depends on something else** (closing time, a tenant setting): extend `SessionExpirationProvider`, register it with `@Injectable(SessionExpirationProvider)` and name it in `expiration.service`. The complete example is on [Expiration strategies](../03-expiration-strategies.md#sessionexpirationprovider-custom-implementation).
- **Exact idle timeouts.** `touchThresholdSeconds: 0` writes on every request, so the stored deadline never trails the last request. It costs one store write per request.
- **`peek` on the issuer itself.** `DefaultSessionIssuer.peek(rawId)` is `restore` without the refresh, for code that holds the concrete class. `peekingSessions` also covers restores made by code you call, and works through the `SessionIssuer` token.

## Pitfalls

- **`SlidingExpiration` alone.** A stolen cookie lives as long as someone keeps using it. Prefer `SlidingCappedExpiration`.
- **Mixed units.** `ttl` and `maxLifetime` are minutes; `touchThresholdSeconds` and `pendingTtlSeconds` are seconds.
- **The idle deadline trails by up to the threshold.** With the default 60 seconds, a sliding session can end up to a minute before `ttl` idle minutes have passed.
- **Lowering `maxLifetime` ends old sessions.** A session already older than the new cap is deleted at its next request, and its user signs in again.
- **`maxLifetime` also ends impersonations.** An impersonation ends once the original login is `maxLifetime` old. See [Impersonation and the active role](../../authn/11-impersonation-and-active-role.md).
- **Polling from the browser counts as activity.** Every HTTP request with the cookie goes through `restore`. `peekingSessions` helps only for checks your server runs itself.

## See also

- [Expiration strategies](../03-expiration-strategies.md)
- [Issuing and restoring sessions](../01-issuing-and-restoring-sessions.md)
- [Session cookie](../07-session-cookie.md): why the cookie has no `Max-Age`
- [Principal revalidation](../../http-socket/09-revalidation.md): socket sweeps already run inside `peekingSessions`
- [Sign a user out on other devices or everywhere](03-sign-out-other-devices-or-everywhere.md)
