# Protect routes and read the caller

Close a controller to anonymous callers with one decorator, read who is calling and how they logged in, keep small values in the session, and keep routes that manage credentials away from API tokens and impersonators. The policies answer 401 or 403 with a stable `error` code, so clients know what to do next.

## When to use

- Routes that only signed-in users may call, whether they come with a session cookie, an API token or a signed request.
- A route needs the caller's id, login method or assurance level.
- A value belongs to the login session, not to the user: a cart, a chosen workspace, a wizard step.
- A route must be reached through a browser session only, or never during an impersonation.

## What you need

- Packages: `@spinajs/authn-http` set up as in [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md), and `@spinajs/http`.

## Steps

1. Put `@Policy(Authenticated)` on the controller, so a route added later cannot be open by mistake. Read the caller with `@Identity()`: `identity` is the type and id, `facts` the authentication facts (`method`, `strategy`, `assurance`, `mfa`, `authenticatedAt`, `impersonator`).

```ts sample
import '@spinajs/authn-http';
import { Authenticated, ClientContext, Identity } from '@spinajs/authn-http';
import type { AuthnClientContext, AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy } from '@spinajs/http';

@BasePath('orders')
@Policy(Authenticated)
export class OrdersController extends BaseController {
  @Get('/')
  public async mine(@Identity() who: AuthnIdentity) {
    return new Ok({ owner: who.identity.id, viaToken: who.facts.method === 'token' });
  }

  @Get('audit-context')
  public async context(@ClientContext() client: AuthnClientContext) {
    // ip is the address from the trusted proxy chain, the one the login throttle and rate limits count.
    return new Ok({ ip: client.ip ?? null, userAgent: client.userAgent ?? null });
  }
}
```

2. Keep per-session values with `SessionIssuer.set(handle, key, value)` and read them back with `@FromSession(key)`. They live in the session store and end with the session.

```ts sample
import '@spinajs/authn-http';
import { Authenticated, AuthnSession, FromSession, NoTokenAuthPolicy } from '@spinajs/authn-http';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Param, Policy, Post } from '@spinajs/http';

@BasePath('cart')
@Policy([Authenticated, NoTokenAuthPolicy])
export class CartController extends BaseController {
  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  @Get('/')
  public async show(@FromSession('cart') cart: string[] | undefined) {
    return new Ok({ items: cart ?? [] });
  }

  @Post('items/:sku')
  public async add(@Param() sku: string, @AuthnSession() session: SessionHandle, @FromSession('cart') cart: string[] | undefined) {
    const items = [...(cart ?? []), sku];
    await this.Sessions.set(session, 'cart', items);
    return new Ok({ items });
  }
}
```

3. Narrow the routes that hand out or change credentials. `NoTokenAuthPolicy` refuses a caller that came with an API token, a JWT, a key or a signature; `NoImpersonationPolicy` refuses an impersonator. Both let an anonymous caller through, so always group them with `Authenticated`.

```ts sample
import '@spinajs/authn-http';
import { Authenticated, Identity, NoImpersonationPolicy, NoTokenAuthPolicy, NotLoggedPolicy } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { BaseController, BasePath, Get, Ok, Policy, Post } from '@spinajs/http';

@BasePath('account')
export class AccountController extends BaseController {
  // The sign-up landing data is for visitors only: a signed-in caller gets 403 already_authenticated.
  @Get('welcome')
  @Policy(NotLoggedPolicy)
  public async welcome() {
    return new Ok({ plans: ['free', 'team'] });
  }

  // A browser session of the account owner only.
  @Post('webhooks/secret')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  public async rotateWebhookSecret(@Identity() who: AuthnIdentity) {
    return new Ok({ owner: who.identity.id, rotated: true });
  }
}
```

4. Try it:

```sh
curl -i localhost:1337/orders                                         # 401 { error: "unauthenticated" }
curl -i -b jar localhost:1337/orders                                  # 200 with the session cookie of recipe 1
curl -i -H 'Authorization: Bearer spt_...' localhost:1337/orders      # 200 with an API token
curl -i -X POST -H 'Authorization: Bearer spt_...' localhost:1337/account/webhooks/secret   # 403 session_required
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant M as AuthnMiddleware
  participant G as Policy gate
  participant A as Action
  C->>M: request with a cookie or a credential header
  M->>M: restore the session, else extract and verify the credential
  M->>G: req.storage.AuthnPrincipal (or null)
  G->>G: Authenticated, NoTokenAuthPolicy, ... in parallel
  G-->>C: 401 unauthenticated or 403 with a code
  G->>A: @Identity(), @FromSession(), @ClientContext()
  A-->>C: the answer
```

- `AuthnMiddleware` runs on every request. An active session cookie wins over `Authorization` and `x-api-key`; without one, the first credential header found is verified through `AuthnService`, with its throttle and audit. A bad credential gives no principal, never a fallback to another one.
- The policies only read `req.storage.AuthnPrincipal` and `req.storage.AuthnSession`. A pending (pre-MFA) session has no principal, so `Authenticated` refuses it.
- A token principal carries no session handle; that is how `NoTokenAuthPolicy` tells it apart.
- The route arguments read the same storage. `@AuthnSession()` and `@FromSession()` see a pending session too: only the policy proves a finished login.

| Policy | Refuses with |
| --- | --- |
| `Authenticated` | 401 `unauthenticated`: no principal, or a pending session |
| `NoTokenAuthPolicy` | 403 `session_required`: a token, JWT, key or signature caller |
| `NoImpersonationPolicy` | 403 `impersonating` |
| `NotLoggedPolicy` | 403 `already_authenticated`; a pending session passes |
| `NoSession` | 403 `session_exists`: any restored session, pending included |
| `MfaSatisfied`, `FreshAuth` | see [Ask for the password or a second factor before a sensitive route](03-ask-again-before-a-sensitive-route.md) |

Details: [Policies](../05-policies.md), [Route arguments](../06-route-arguments.md), [Request authentication](../01-request-authentication.md).

## Variations

- **Permissions, not only sign-in.** These policies answer "who is calling". What the caller may do belongs to [`@spinajs/authz-http`](../../authz-http/README.md), which reads the same principal.
- **Socket controllers.** `@spinajs/authn-http/socket` turns the session cookie into a socket principal ([Socket sessions](../18-socket-sessions.md)).
- **Credentials in another header.** Add a `CredentialExtractor` ([Credential extractors](../02-credential-extractors.md#credentialextractor-custom-implementation)); the policies work unchanged.
- **Log every signed-in request.** A server middleware with an `Order` above 5 reads `storage.AuthnPrincipal` in `onFinish` ([example](../01-request-authentication.md#log-every-signed-in-request-with-its-client-address)).
- **A rule on every request.** With `authn.http.hooks.request: true`, `authn.request` action hooks see each request's principal, method and path and may refuse it with 403 ([Action hooks](../23-action-hooks.md)).

## Pitfalls

- **Checking `req.storage.AuthnSession` instead of a policy.** A pending session sits there too; it has not passed its second factor.
- **`NoTokenAuthPolicy` alone.** It passes anonymous callers. Write `@Policy([Authenticated, NoTokenAuthPolicy])`.
- **Stacking `@Policy` decorators for AND.** Two stacked `@Policy` decorators are alternatives (OR); an array in one `@Policy` is a group (AND). See [Guard routes with policies and route middlewares](../../http/recipes/03-guard-routes-with-policies-and-middlewares.md).
- **Returning `@SessionId()`.** The raw session id is the bearer secret of the cookie. Use `@AuthnSession()`, the handle, when a route needs to name the session.
- **Session data for an API token.** A token caller has no session, so `@FromSession()` gives `undefined` and `@AuthnSession()` `null`. Keep session-data routes behind `NoTokenAuthPolicy`, as the cart does.

## See also

- [Policies](../05-policies.md)
- [Route arguments](../06-route-arguments.md)
- [Ask for the password or a second factor before a sensitive route](03-ask-again-before-a-sensitive-route.md)
- [Let scripts call your API with tokens next to browser sessions](06-give-scripts-api-tokens.md)
