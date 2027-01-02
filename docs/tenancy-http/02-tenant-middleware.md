# `TenantMiddleware` and route declarations

`TenantMiddleware` sets the tenant scope of a request before the policy gate, so the policies, the action and everything it calls run in that scope. Each route declares what it needs: one tenant (`@TenantRoute()`), no tenant (`@NoTenant()`), or every tenant (`@AllTenants(reason)`). A route that needs a tenant and gets none is refused with one answer that does not tell which tenants exist.

## How it works

**At startup**, for each route, `BaseController` builds the route middlewares (see [Route middlewares](../http/14-route-middlewares.md)):

1. `TenantMiddleware` is mounted by `http.routes.middlewares: ['TenantMiddleware']` (every route; a tenant is then required), by a route decorator on the controller or the route, or by `@Middleware(TenantMiddleware, declaration)`. It is `@NewInstance()`: each mount gets its own instance with its own declaration.
2. The constructor checks the declaration: `tenancy` must be `'required'`, `'none'` or `'all'`, and `'all'` needs a non-blank `reason`. Anything else throws `InvalidArgument`, and the route fails to register.
3. `isEnabled(route, controller)` keeps exactly one instance per route: the route's own declaration wins over the controller's, and either wins over the global entry. Of two declarations on one target, the one written higher (applied last) wins.
4. `resolve()` of a `'required'` instance builds the resolver chain from `tenancy.http.resolvers` with `tenantResolvers()`. A bad name fails the startup with `InvalidOption`.

**Per request**, `onBefore(ctx)` runs in the `'beforePolicy'` stage:

1. `scopeOf(ctx)` picks the scope by the declaration:
   - `'none'`: no scope;
   - `'all'`: `allTenantsScope(reason)`, `{ kind: 'all', reason }`, unless the principal's session or token is bound to one tenant (see [Sessions and API tokens bound to a tenant](#sessions-and-api-tokens-bound-to-a-tenant)): that request is refused with `TenantRefused`;
   - `'required'`: `admit(ctx)` runs `resolveTenant(chain, httpSource(ctx))` (see [Tenant resolvers](01-tenant-resolvers.md)) and gives `tenantScopeOf(tenant)`. On an undeclared route of a controller in `tenancy.http.optionalControllers`, a request that names no tenant skips `admit()` and runs with no scope (see [Sign-in routes of other packages](#sign-in-routes-of-other-packages)).
2. `admit()` throws `TenantRefused` when the proposed tenant is refused (`TenantUnavailable`) or when no resolver proposed one. Any other error (a registry outage) is thrown as itself and answered 500.
3. `applyTenantScope(ctx.storage, scope)` of `@spinajs/tenancy` writes the scope to `req.storage.Tenant`, or deletes it for `'none'`. A change of scope also drops the authz cache loaded under the previous one, and runs the guards registered with `onTenantScopeChange()`. A switch from one tenant to another throws `TenantSwitchDenied`.
4. The policy gate, the later middlewares and the action run with that store, so `tenantScope()`, `currentTenant()` and `requireTenant()` answer the request's tenant. A refused request reaches neither the policies nor the action.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server middlewares
  participant T as TenantMiddleware
  participant R as Resolver chain
  participant A as admitTenant
  participant P as Policy gate
  participant H as Action
  C->>S: GET acme.app.example.com/projects
  S->>T: req.storage with Principal, proxyTrust
  T->>R: httpSource(ctx)
  R-->>T: { slug: 'acme' }
  T->>A: proposal, principal
  A-->>T: TenantRecord, or TenantUnavailable
  T->>T: applyTenantScope(req.storage, scope)
  T->>P: scope set
  P->>H: allowed
  H-->>C: 200
  Note over T,C: TenantUnavailable or nothing proposed: TenantRefused, 404
```

### The refusal

`TenantRefused` extends `CodedHttpException` with the code `tenant.unavailable`:

| `tenancy.http.unknownTenant` | Status | Message |
| --- | --- | --- |
| `404` (default) | 404 | `Not found` |
| `403` | 403 | `Forbidden` |

An unknown, inactive, forbidden or missing tenant gets the same status, headers and body; the body includes `{ status: 404, code: 'tenant.unavailable', detail: 'Not found' }`. The reason stays on the server: `refusal.inner` holds the `TenantUnavailable`, whose `reason` is `'unknown'`, `'inactive'` or `'forbidden'`. A request that names no tenant at all has the reason `'unknown'`.

### Reading the scope

`@spinajs/tenancy-http` adds `Tenant?: TenantScope` to `IActionLocalStoregeContext`, so `req.storage.Tenant` is typed. Inside the action, read it with `tenantScope()` or `currentTenant()` of `@spinajs/tenancy`. A later `'beforePolicy'` middleware or a policy reads `req.storage.Tenant`; `onBefore` hooks run outside the request's AsyncLocalStorage context.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@TenantRoute()` | class or method | none | Mounts `TenantMiddleware` with `{ tenancy: 'required' }`: the request is refused unless a resolver names a tenant it may enter |
| `@NoTenant()` | class or method | none | Mounts `{ tenancy: 'none' }`: the route runs with no tenant scope, and a scope already in the store is removed. For login, health checks, a tenant picker |
| `@AllTenants(reason)` | class or method | `reason`: non-blank text, trimmed | Mounts `{ tenancy: 'all', reason }`: the route runs in the cross-tenant scope. A blank reason throws `InvalidArgument` at import |
| `@Middleware(TenantMiddleware, declaration?)` (`@spinajs/http`) | class or method | a `TenantRouteDeclaration`; none means `'required'` | The same as the decorators above; a declaration they could not write fails the route registration |

Precedence on one route:

1. A declaration on the route wins over one on its controller.
2. Of two declarations stacked on one method, the upper one wins.
3. A subclass's class declaration wins over its parent's for the inherited routes; a route the subclass overrides takes its own declaration.
4. Without any declaration, the global `http.routes.middlewares` entry applies (`'required'`, or a tenant only where the request names one on a controller of `tenancy.http.optionalControllers`). Without that entry, the route has no `TenantMiddleware` and its scope is left as the store has it.

The build records the reason of `@AllTenants(reason)` in the manifest's `tenancy` section when it is a string literal written in place (see [Tenancy facts](../manifest/07-recorded-facts.md#tenancy-facts)).

## Sign-in routes of other packages

A package that does not know tenancy cannot declare its routes. With `'TenantMiddleware'` on every route, `POST /auth/login` of `@spinajs/authn-http` and `GET /auth/oidc/:provider` of `@spinajs/authn-oidc` therefore answer 404 on a host that names no tenant. List their controllers by class name:

```ts
tenancy: { http: { optionalControllers: ['AuthnLoginController', 'AuthnMfaController', 'OidcController'] } },
```

On a route of a listed controller that carries no declaration:

| The request | Runs |
| --- | --- |
| names a tenant it may enter (`shop.acme.example`) | in that tenant's scope, as on any other route; a session it issues is bound to the tenant |
| names a tenant that is unknown, inactive or closed to the caller, or that the caller's session or token is not bound to | not at all: the same refusal as elsewhere |
| names no tenant (`app.example.com`), or names one only in the `x-tenant` header of an anonymous caller | with no scope, as on a `@NoTenant()` route, also for a caller whose session is bound to a tenant, unless the `session` or `principal` resolver reads one for it; a session it issues is bound to no tenant |

**An anonymous `x-tenant` header names no tenant.** Any client can set it, so `HeaderTenantResolver` is asked only for an authenticated principal, and who signs in is anonymous. On a listed controller `POST /auth/login` with `x-tenant: acme` therefore succeeds, also when no such tenant exists, but its session is bound to no tenant, and every route that requires a tenant refuses it, the ones called with the same header included. An application whose clients name the tenant only in that header has two ways out:

- Sign in on a source an anonymous caller may name a tenant with: the tenant's host (`domain` or `subdomain`, also through `X-Forwarded-Host` of a trusted proxy). The route parameter (`path`) counts too, but the sign-in routes of the packages have none, so it takes a sign-in route of your own.
- Bind the session after the sign-in with a tenant switcher (see [Sessions and API tokens bound to a tenant](#sessions-and-api-tokens-bound-to-a-tenant)).

The rules of the list:

- **A declaration stays decisive.** `@TenantRoute()` on the route or its class requires a tenant on a listed controller too.
- **The class name decides, exactly.** A controller below the same path or one that extends a listed controller is not listed with it, and every controller of the name is. List a controller you replaced through DI under the name of the replacement. A name that no controller has opens nothing: the sign-in keeps answering 404.
- **List sign-in controllers only:** those that sign a caller in, finish a sign-in or say who is signed in, such as `AuthnLoginController`, `AuthnMfaController` (the second step) and `OidcController`. A controller that issues other credentials, such as the API tokens of `AuthnTokensController`, or that reads or changes data of a tenant does not belong in the list: what its actions issue or change belongs to a tenant, so they need that tenant's scope.
- **A sign-in on the base host gives a session bound to no tenant.** `@AllTenants` routes admit such a session, so give each of them a policy that says who may enter.
- **`@Public` opens nothing here.** It says a route needs no sign-in, not that it needs no tenant: a public catalogue still belongs to one.
- **On your own controllers use `@NoTenant()`,** except for a sign-in that must also work on a tenant's host: `@NoTenant()` ignores the host, so its session would be bound to no tenant there. List that controller too.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.routes.middlewares` (`@spinajs/http`) | entry[] | `[]` | add `'TenantMiddleware'` | Mounts `TenantMiddleware` on every route, requiring a tenant where no decorator says otherwise |
| `tenancy.http.resolvers` | string[] | `['domain', 'subdomain', 'path', 'header', 'principal', 'session']` | registered resolver names | The chain a `'required'` route asks |
| `tenancy.http.unknownTenant` | number | `404` | `404`, `403` | The status of `TenantRefused` |
| `tenancy.http.optionalControllers` | string[] | `[]` | controller class names | The controllers whose undeclared routes run with no scope when the request names no tenant |

```ts
http: { routes: { middlewares: ['TenantMiddleware'] } },
tenancy: { http: { unknownTenant: 404 } },
```

All `tenancy.http.*` keys are on the [Configuration](04-configuration.md) page.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `TenantMiddleware` | registered as `RouteMiddleware` and as itself; `@NewInstance()`, resolved per route with its declaration as the constructor argument | `TenantMiddleware` | your subclass | Subclass it, mark the subclass `@NewInstance()`, and `DI.register(Mine).as(TenantMiddleware)` before the controllers resolve. Override the protected `scopeOf(ctx)` to pick the scope differently, or `admit(ctx)` to wrap the admission: it runs wherever a tenant is required, and on the routes of `tenancy.http.optionalControllers` for a request that names one |
| `TenantRefused` | none: thrown by `admit()` | `TenantRefused` | your own error from an `admit()` override | Shape the answer through the `@spinajs/http` error handling (see [Error handling](../http/11-error-handling.md)) |

### `TenantMiddleware`: custom implementation

Log why a request was refused its tenant, while the client keeps getting the same answer for every reason.

```ts sample
import { DI, NewInstance } from '@spinajs/di';
import type { IMiddlewareContext } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { TenantUnavailable } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import { TenantMiddleware, TenantRefused } from '@spinajs/tenancy-http';

@NewInstance()
export class LoggedTenantMiddleware extends TenantMiddleware {
  @Logger('tenancy')
  protected Log!: Log;

  protected override async admit(ctx: IMiddlewareContext): Promise<TenantRecord> {
    try {
      return await super.admit(ctx);
    } catch (err) {
      if (err instanceof TenantRefused) {
        const reason = err.inner instanceof TenantUnavailable ? err.inner.reason : 'unknown';
        this.Log.warn({ route: ctx.path, reason }, 'Tenant refused (${reason}) on ${route}');
      }
      throw err;
    }
  }
}

// The decorators and the 'TenantMiddleware' entry of http.routes.middlewares now build the subclass.
DI.register(LoggedTenantMiddleware).as(TenantMiddleware);
```

## Important behaviour

- **Opt-in.** Installing the package requires a tenant nowhere. Add `'TenantMiddleware'` to `http.routes.middlewares`, or decorate the controllers.
- **Before the policies.** `TenantMiddleware` runs in the `'beforePolicy'` stage, so policies see the scope; it runs after the server middlewares, so the principal and `req.storage.proxyTrust` are in the store. `TenantMiddleware` must be the first `'beforePolicy'` middleware: list `'TenantMiddleware'` first in `http.routes.middlewares` (global entries mount before decorator ones) and mount no other `'beforePolicy'` middleware ahead of it; one ahead of it runs without the scope.
- **One answer for every reason.** Unknown, suspended, forbidden and missing tenants answer alike; only `inner` tells them apart. `403` gives the same body with another status.
- **Fail closed.** A registry or access-check failure is thrown, never read as "no tenant": the request gets a 500 and the action does not run.
- **`@NoTenant()` clears.** A `'none'` route deletes any `Tenant` key already in the store, and the authz cache with it.
- **Only `'required'` builds a chain.** `'none'` and `'all'` instances never ask a resolver, so a bad `tenancy.http.resolvers` fails the startup only when some route requires a tenant.
- **Cross-tenant routes check only the credential's binding.** `@AllTenants` refuses a session or token bound to one tenant and sets `{ kind: 'all' }` for every other caller, anonymous ones included; restrict those routes with a policy.
- **Idempotency keys stay in their tenant.** `TenantIdempotencyScope`, an `IdempotencyScopePart` of `@spinajs/http`, adds the scope this middleware set to the scope of every `@Idempotent` key: `tenant:<id>`, or `tenant:*` for `@AllTenants` whatever its reason. One user's, or anonymous callers', `Idempotency-Key` in two tenants runs once in each and is never replayed, nor refused as in flight or reused, across them, also by the replay before the policies, which runs after this middleware. A request with no scope keeps the key it had without tenancy. See [Idempotency scope](../http/26-idempotency.md#scope).

## Best practices

- Mount `'TenantMiddleware'` globally and mark the few open routes `@NoTenant()`: a route forgotten by a developer then fails closed.
- Give `@AllTenants` a reason a reviewer understands (`'nightly billing export'`); it is the reason of the cross-tenant scope.
- Read the tenant in actions with `requireTenant()`: it throws `TenantRequired` when the route is open by mistake.
- Log refusals with their reason through an `admit()` override (see the sample above); the answer never carries it.

## Patterns and antipatterns

```ts
// Don't: read the tenant header in the action; it skips the admission and TenantAccess
@Get()
public list(@Header('x-tenant') tenant: string) {
  return this.Projects.of(tenant);
}

// Do: let TenantMiddleware admit it, then read the scope
@Get()
public list() {
  return this.Projects.of(requireTenant().id);
}
```

```ts
// Don't: a hand-written declaration with a typo fails the route registration
@Middleware(TenantMiddleware, { tenancy: 'None' })

// Do
@NoTenant()
```

## Examples

### A tenant API with an open login and an operator report

```ts sample
import { BaseController, BasePath, Get, Ok, Post } from '@spinajs/http';
import { currentTenant, requireTenant, tenantScope } from '@spinajs/tenancy';
import { AllTenants, NoTenant, TenantRoute } from '@spinajs/tenancy-http';

@BasePath('api')
@TenantRoute()
export class ApiController extends BaseController {
  @Get('me')
  public me() {
    return new Ok({ tenant: requireTenant().id });
  }

  @NoTenant()
  @Post('login')
  public login() {
    return new Ok({ tenant: currentTenant()?.id ?? null });
  }

  @AllTenants('operator usage report')
  @Get('usage')
  public usage() {
    // { kind: 'all', reason: 'operator usage report' }
    return new Ok({ scope: tenantScope() });
  }
}
```

### A policy that reads the tenant

```ts sample
import { BasePolicy } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Forbidden } from '@spinajs/exceptions';
// Types req.storage.Tenant.
import '@spinajs/tenancy-http';

/** Only tenants on the beta list reach the routes it guards. */
export class BetaTenantsOnly extends BasePolicy {
  protected readonly beta = new Set(['acme']);

  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request): Promise<void> {
    const scope = req.storage.Tenant;
    if (scope?.kind !== 'tenant' || !this.beta.has(scope.tenant.id)) {
      throw new Forbidden('beta tenants only');
    }
  }
}
```

## Sessions and API tokens bound to a tenant

`@spinajs/authn-session` binds a session to the tenant scope it is issued, rotated, elevated or reissued in (`principal.authn.tenant`). After admitting the request's tenant, `TenantMiddleware` refuses a session principal whose session is bound to another tenant, to all tenants (`'*'`), or to none, with the route's tenant refusal (404, or 403 with `tenancy.http.unknownTenant: 403`). The binding is compared with the admitted tenant id exactly, so a session of `acme` is refused in `acme2`. An API token of `@spinajs/authn-token` is bound to the tenant scope it was created in (`principal.authn.tenant`, the same member): a token bound to another tenant or to all tenants is refused the same way; a token bound to none (created outside any tenant, by `authn:token-create`, or before tenant binding) is not checked, and `canEnter` decides for it. The check is `assertCredentialTenant(principal, tenantId)`, exported for other entry points. `TenantMiddleware` runs it for both principals of the request, the one authz established (`Principal`) and the credential's (`AuthnPrincipal`), so a share-link or service principal in front of a bound credential does not hide its binding. Routes declared `@NoTenant()` admit no tenant and do not check the binding. Routes declared `@AllTenants(reason)` refuse a session or token bound to one tenant, the same way, so a credential made for one tenant never acts across tenants, even on a route whose policy is too broad; one bound to all tenants (`'*'`, for example a session rotated on an `@AllTenants` route) or to none passes, and the route's policy decides. An operator who signed in on a tenant's host needs a session issued outside any tenant to use cross-tenant routes.

A session issued on a route without a tenant (a login at `app.example`) is bound to none. A tenant switcher binds it:

```ts
// in an action of a route declared @NoTenant(), with the request's principal and session (req.storage.AuthnSession)
await admitTenant(tenant, principal);                                              // TenantUnavailable when it may not enter
const handle = await runInTenant(tenant, () => issuer.rotate(session.handle));     // send the new handle as the session cookie

// POST /user/tokens on shop.acme.example: the new token works in acme only; sent to shop.globex.example it gets 404
```

## Rate limits

The package registers `TenantIdempotencyScope`, the `IdempotencyScopePart` that `@Idempotent` and `@ResponseCache` key by, and `@RateLimit` keys by its tenant part (and by no other registered part): every rate-limit key carries the tenant of the request (`tenant:<id>`, `tenant:*` across all tenants), and `by: 'tenant'` counts a whole tenant. `TenantMiddleware` runs before the limit, so the counted tenant is the admitted one; a route that requires a tenant refuses a request without one before it is counted. See [Throttling](../http/18-throttling.md#scope-parts-and-by-tenant). Installing the package restarts every rate-limit counter once, because the keys change.

## Related

- [Tenant resolvers and the request source](01-tenant-resolvers.md): what `admit()` asks.
- [Route middlewares](../http/14-route-middlewares.md): stages, global entries, `isEnabled`.
- [Policies](../http/13-policies.md): the gate that runs after the scope is set.
- [`@spinajs/tenancy`](../tenancy/README.md): `applyTenantScope`, `requireTenant`, `onTenantScopeChange`, `TenantSwitchDenied`.
