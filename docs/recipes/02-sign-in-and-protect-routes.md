# Sign users in and protect routes

Let users log in with a login and password, keep them signed in with a server-side session cookie, and decide per route who may call it. Authentication (`@spinajs/authn-*`) answers "who is calling"; authorization (`@spinajs/authz-*`) answers "may this caller do this". The login, logout and session routes come with the packages; you write only your own routes.

## When to use

- A web app or SPA where people sign in with a password and the browser keeps a cookie.
- You want login throttling, session expiry, logout everywhere and permission checks without writing them yourself.

## What you need

- Packages: `@spinajs/users`, `@spinajs/authn`, `@spinajs/authn-orm`, `@spinajs/authn-session`, `@spinajs/session-provider-db`, `@spinajs/authn-local`, `@spinajs/authn-http`, `@spinajs/authz`, `@spinajs/authz-rbac`, `@spinajs/authz-http`, and the HTTP and ORM setup of [Build a REST API for one resource](01-build-a-rest-api.md).
- The migrations of these packages applied: `npx spinajs migrate-up` after the first build. Each package registers its own migrations when imported.
- The package set per app type is listed in [Contracts and packages](../authn/02-contracts-and-packages.md#package-set-per-app-type).

## Steps

1. Import the packages in the app entry, before anything resolves `Controllers` or `HttpServer`. `@spinajs/authn-http` registers its middleware on import; loaded later, it misses the server's middleware list and no request is authenticated. No authn package imports `@spinajs/users`, so import it yourself.

```ts sample
import '@spinajs/orm-sqlite';
import '@spinajs/users';
import '@spinajs/authn-orm';
import '@spinajs/authn-session';
import '@spinajs/session-provider-db';
import '@spinajs/authn-local';
import '@spinajs/authn-http';
import '@spinajs/authz-rbac';
import '@spinajs/authz-http';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import { Orm } from '@spinajs/orm';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Orm);
  await DI.resolve(Controllers);
  await (await DI.resolve(HttpServer)).start();
}

void main();
```

2. Configure the login method, the stores, the cookie and the roles. Keep the secrets out of the file. `AUTHN_HASH_KEY` has 32 characters or more and keys the rows of `DbAuthnThrottle`; outside development and test the app does not boot without it.

```ts
// src/config/auth.ts
export default {
  db: { Aliases: { 'session-provider-connection': 'main', authz: 'main' } },
  http: { cookie: { secret: process.env.COOKIE_SECRET } },
  authn: {
    strategies: [{ name: 'local', service: 'LocalPasswordStrategy' }],
    // one backoff for every instance of the app
    throttle: { service: 'DbAuthnThrottle' },
    audit: { hashKey: { secret: process.env.AUTHN_HASH_KEY } },
    // password mails; the default queue connection drops them, which the boot refuses in production
    local: { mail: { delivery: 'inline' } },
    session: {
      service: 'DbSessionStore',
      cookie: { sameSite: 'lax' },
    },
  },
  authz: {
    models: ['RbacModel'],
    admin: { backend: 'DbAuthzAdminBackend' },
    // the first one is for step 3, which grants a role
    permissions: { 'authz:assignments.manage': {}, 'order:read': {}, 'order:refund': { consistency: 'fresh' } },
    rbac: {
      roles: {
        customer: { grants: ['order:read'] },
        support: { extends: ['customer'], grants: ['order:refund'] },
      },
    },
  },
};
```

3. Create the first user with a password and a role, and activate the account:

```sh
npx spinajs rbac:user-create -e ada@acme.com -l ada -p 'Correct-Horse-42' -r support
npx spinajs rbac:user-activate ada@acme.com true
```

4. Protect your routes. `@Policy(Authenticated)` only asks for a signed-in caller. `@Access` asks for a permission, on the row the route works on when you name it.

```ts sample
import { Authenticated, Identity } from '@spinajs/authn-http';
import type { AuthnIdentity } from '@spinajs/authn-http';
import { authz } from '@spinajs/authz';
import { Access, CurrentPrincipal, fromParam } from '@spinajs/authz-http';
import type { Principal } from '@spinajs/authz';
import { BaseController, BasePath, Get, Ok, Param, Policy, Post } from '@spinajs/http';

@BasePath('me')
@Policy(Authenticated)
export class MeController extends BaseController {
  /** Who is calling and how they signed in. */
  @Get('/')
  public me(@Identity() who: AuthnIdentity) {
    return new Ok({ id: who.identity.id, method: who.facts.method, assurance: who.facts.assurance });
  }
}

@BasePath('orders')
export class OrdersController extends BaseController {
  @Get(':id')
  @Access('order:read', { resource: fromParam('id', 'order') })
  public async get(@Param() id: string, @CurrentPrincipal() me: Principal) {
    // The same engine answers inside the action: show the refund button only to those who may use it.
    const canRefund = await authz().can(me, 'order:refund', { type: 'order', id });
    return new Ok({ id, canRefund });
  }

  @Post(':id/refund')
  @Access('order:refund', { resource: fromParam('id', 'order') })
  public refund(@Param() id: string) {
    return new Ok({ id, status: 'refunded' });
  }
}
```

5. Sign in and call the routes. The login answer sets the session cookie; every later request sends it.

```sh
curl -c jar.txt -X POST localhost:3000/auth/login -H 'content-type: application/json' \
  -d '{"login":"ada@acme.com","password":"Correct-Horse-42"}'
# 200 with the principal summary, Set-Cookie: the session cookie
curl -b jar.txt localhost:3000/me
# 200 {"id":"...","method":"password","assurance":"aal1"}
curl -b jar.txt -X POST localhost:3000/orders/1042/refund
# 200 for a support user, 403 problem+json for a customer
curl -b jar.txt -X POST localhost:3000/auth/logout
curl -b jar.txt localhost:3000/me
# 401: the session has ended
```

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant AM as AuthnMiddleware
  participant PM as PrincipalMiddleware
  participant AP as AccessPolicy
  participant R as Your route
  B->>AM: POST /orders/1042/refund + session cookie
  AM->>AM: restore session, req.storage.AuthnPrincipal
  AM->>PM: next()
  PM->>PM: req.storage.Principal
  PM->>AP: policy gate
  AP->>AP: authz check order:refund on order 1042
  AP->>R: allowed
  R-->>B: 200
  Note over AP,B: no principal 401, denied 403
```

- `POST /auth/login` runs `AuthnService.authenticate()`: the throttle counts the attempt, `LocalPasswordStrategy` checks the password against the hash `@spinajs/users` stores, and `DefaultSessionIssuer` issues a session kept by `DbSessionStore`. See [Password login](../authn-local/01-password-login.md) and [Login, logout and MFA routes](../authn-http/08-login-logout-and-mfa-routes.md).
- On every request `AuthnMiddleware` restores the session from the cookie and leaves the caller in `req.storage.AuthnPrincipal`; `PrincipalMiddleware` of `@spinajs/authz-http` turns it into the authorization principal. See [Request authentication](../authn-http/01-request-authentication.md).
- `@spinajs/users` builds `user:<Uuid>` principals and is the identity store the login reads. `rbac:user-create` granted `support` through `AuthzAdmin`, which writes the assignment to the `authz` connection.
- `@Access` checks the permission with the RBAC model before the action runs. The check and `authz().can()` in the action share one per-request decision cache. See [Protecting routes](../authz-http/01-protecting-routes.md).

## Variations

- **A second factor.** Add `@spinajs/authn-totp`: users enrol under `/user/mfa`, and the login answers `{ "MfaRequired": ["totp"] }` until `POST /auth/mfa/verify`. Guard sensitive routes with `@Policy(MfaSatisfied)`; see [Require a second factor](../authn/recipes/03-require-a-second-factor.md).
- **A recent login for a dangerous action.** `@Policy(FreshAuth, 300)` lets the route run only within five minutes of a login, or with the password in `reauthPassword`; see [Protect a sensitive action](../authn/recipes/07-protect-a-sensitive-action.md).
- **API tokens next to sessions.** Add `@spinajs/authn-token` and `{ name: 'token', service: 'TokenStrategy' }`; clients then send `Authorization: Bearer <token>` and the same `@Access` rules apply. See [`@spinajs/authn-token`](../authn-token/README.md).
- **Single sign-on.** `@spinajs/authn-oidc` adds one `oidc:<provider>` strategy per provider; see [`@spinajs/authn-oidc`](../authn-oidc/README.md).
- **Sign in from code**, for a CLI or a test: `AuthnService.authenticate({ kind: 'password', login, password }, ctx)`; see [Sign a user in from code](../authn/recipes/01-sign-in-from-code.md).
- **Self-service registration** with `users.registration.enabled`: `POST /auth/register` of [`@spinajs/authn-http`](../authn-http/22-registration-route.md).

## Pitfalls

- **Import order.** `@spinajs/authn-http` imported after `Controllers` or `HttpServer` resolved authenticates nothing. It logs an error naming the fix.
- **The public cookie secret.** `http.cookie.secret` defaults to a value everybody knows; outside development and test the boot refuses it.
- **Memory stores in production.** `@spinajs/authn-session` defaults to `MemorySessionStore`: sessions end with the process and are not shared between instances. Name `DbSessionStore` (or the Redis or DynamoDB store) in `authn.session.service`.
- **A pending session is not signed in.** A user who still owes a second factor has a cookie but no principal: `Authenticated` answers 401 until the factor is verified.
- **`@Policy` and `@Access` side by side are alternatives.** A separate `@Policy(X)` next to `@Access` lets the route run when `X` alone passes. Put extra checks in `@Access(..., { also: [X] })`.

## See also

- [`@spinajs/authn`](../authn/README.md) and [authn recipes](../authn/recipes/README.md)
- [`@spinajs/authz`](../authz/README.md) and [authz recipes](../authz/recipes/README.md)
- [users recipes](../users/recipes/README.md)
- [Push live updates to browsers](08-push-live-updates.md): the same session cookie on a WebSocket
