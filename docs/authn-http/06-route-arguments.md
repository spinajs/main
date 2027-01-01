# Route arguments

Parameter decorators hand a route what [`AuthnMiddleware`](01-request-authentication.md) found: the caller's principal, identity and authentication facts, the session, its handle or raw id, or a value stored in it. They read `req.storage`, never the cookie. Four of them, `@ActiveSession()`, `@PendingSession()`, `@CurrentSession()` and `@AuthnPrincipal()`, refuse the request instead of giving `null`.

## How it works

1. Each decorator registers a route parameter of a named type, for example `AuthnIdentityArg`. The three session decorators that refuse share `AuthnRequiredSessionArg`.
2. `@spinajs/http` resolves the route argument class by that name from the root container. The package registers its classes there when it loads (`registerAuthnHttpV3()`).
3. Per request, the class's `extract()` returns the value from `req.storage.AuthnPrincipal` or `req.storage.AuthnSession`.
4. The arguments that refuse run after the body, the route parameters and the headers (`Priority` -10): a refused body answers before a missing session.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Identity()` | parameter | | `AuthnIdentity` `{ identity: { type, id }, facts }` of `req.storage.AuthnPrincipal`, or `null` without an authenticated principal (a pending session gives `null`). `facts` is the principal's `authn` (`method`, `strategy`, `assurance`, `mfa`, `authenticatedAt`, `mfaAt?`, `impersonator?`, `sessionHandle?`). For an agent, `identity` is the agent, not `onBehalfOf`. |
| `@ActiveSession(options?)` | parameter | `identity: 'user'` | The active `Session` of the request. 403 `session_required` without one, for a pending one, and with `identity: 'user'` for the session of anything but a user. |
| `@PendingSession()` | parameter | | The `Session` that waits for its second factor. 401 `unauthenticated` without a session, 403 `mfa_not_pending` for an active one. |
| `@CurrentSession()` | parameter | | The `Session` of the request, pending or active. 401 `unauthenticated` without one. Not authentication: check `handle.state`. |
| `@AuthnPrincipal()` | parameter | | The authenticated `Principal` of the request, or 401 `unauthenticated`. `@CurrentPrincipal()` of `@spinajs/authz-http` gives the principal authorization decides on instead, and never refuses. |
| `@AuthnSession()` | parameter | | The `SessionHandle` of `req.storage.AuthnSession`, pending included, or `null`. Not authentication: check `handle.state`. |
| `@SessionId()` | parameter | | The raw id of the restored session, pending included, or `null`. An unknown or expired cookie gives `null`. Never log or return it. |
| `@FromSession(key)` | parameter | `key`: non-empty string, checked when the decorator runs | The value stored under `key` in the session data (`SessionIssuer.set()`), or `undefined` without a session or key. Pending sessions included. |
| `@ClientContext()` | parameter | | `AuthnClientContext` `{ ip?, userAgent?, session?, principal? }`: `req.storage.ClientIp` (never Express's ip), the `User-Agent` header, `req.storage.AuthnSession` (pending included) and `req.storage.AuthnPrincipal`. For a handler that needs the client or the principal and may not have one. |
| `@RequestContext(purpose, options?)` | parameter | `purpose`: `'login'`, `'request'`, `'reauth'` or `'link'`; `session: false` | The `AuthnContext` that the services of `@spinajs/authn` take: `purpose`, `now`, `req.storage.ClientIp` and the `User-Agent` header when there are any, and the handle of `req.storage.AuthnSession`, pending included. `session: false` leaves the handle out: for a public route that does not act on the session the caller may hold. Never refuses. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `AuthnIdentityArg`, `AuthnSessionArg`, `AuthnSessionIdArg`, `AuthnSessionDataArg`, `AuthnClientContextArg`, `AuthnRequiredSessionArg`, `AuthnPrincipalArg`, `AuthnRequestContextArg` | registered `.asSelf()` on the root container at package load, looked up by class name | the classes in `src/args/authn.ts` (not exported) | | Not meant to be replaced. Write your own argument as in [Custom route arguments](../http/05-custom-route-arguments.md). |

## Important behaviour

- `@AuthnSession()`, `@SessionId()` and `@FromSession()` see pending sessions. Guard the route with [`Authenticated`](05-policies.md) when it needs a signed-in caller.
- `@Identity()` counts a principal only when `authenticated` is `true`, as `Authenticated` does.
- An active session that gave no principal is dropped from `req.storage.AuthnSession` by `AuthnMiddleware`, so these arguments give `null` for it.

## Best practices

- Take a session or principal the route cannot work without with an argument that refuses, and keep the policies: a policy answers before the rate limit and the body, and decides who may call the route.
- Pass `@RequestContext()` to a service of `@spinajs/authn`, never a context built from `req.ip`: throttles and audit events count the `ClientIp`.
- Prefer `@Identity()` over `@Req()` plus `req.storage.AuthnPrincipal`: it narrows to the fields a route needs.
- Store small per-session values with `SessionIssuer.set(handle, key, value)` and read them with `@FromSession(key)`.

## Patterns and antipatterns

```ts
// Don't: the raw session id is a bearer secret
@Get('debug')
public async debug(@SessionId() id: string | null) {
  return new Ok({ session: id });
}

// Do: the handle identifies the session without being usable as a cookie
@Get('debug')
public async debug(@AuthnSession() handle: SessionHandle | null) {
  return new Ok({ state: handle?.state ?? null });
}
```

## Examples

### Show the caller's assurance level and remembered cart

```ts sample
import '@spinajs/authn-http';
import { Authenticated, FromSession, Identity } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('checkout')
@Policy(Authenticated)
export class CheckoutController extends BaseController {
  @Get('/')
  public async summary(@Identity() who: AuthnIdentity, @FromSession('cart') cart: unknown) {
    return new Ok({
      user: who.identity.id,
      // Payment needs a passed second factor.
      canPay: who.facts.assurance === 'aal2',
      cart: cart ?? [],
    });
  }
}
```

## Related

- [Route arguments in `@spinajs/http`](../http/04-route-arguments.md): how route arguments resolve.
- [Policies](05-policies.md): guard the route before reading these values.
- [`@spinajs/authn-session`](../authn-session/README.md): `SessionHandle`, session data and `SessionIssuer.set()`.
