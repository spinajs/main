# Refuse callers who may not enter the tenant

A user of `acme` opens `globex.app.example.com`, or sends `X-Tenant: globex` to the API. `TenantMiddleware` must refuse the request before any policy or action runs, answer the same way it answers for a tenant that does not exist, and still let you see in the logs why it refused.

## When to use

- Users belong to some tenants only, and a changed host name or header must not take them into another.
- The answer must not reveal which tenants exist.
- Support needs the reason of a refusal (unknown, suspended, not a member) without the client seeing it.

## What you need

- Packages: `@spinajs/tenancy-http`, `@spinajs/tenancy`, `@spinajs/http`, `@spinajs/di`, `@spinajs/log`, `@spinajs/principal`
- Membership on the principal, or a `TenantAccess` rule that knows it: see step 1.
- An authenticated principal in the request store, from `@spinajs/authn-http` or `@spinajs/authz-http`.

## Steps

1. Tell tenancy who is a member. The default rule, `PrincipalAttributeTenantAccess`, admits an authenticated principal whose `attributes.tenants` lists the tenant id. Fill that attribute from the user record with a `PrincipalAttributeProvider` ([Put user data on the principal](../../users/recipes/08-put-user-data-on-the-principal.md)), or replace the rule ([Control who may enter a tenant](../../tenancy/recipes/03-control-who-may-enter.md)).
2. Pick the status of a refusal: `tenancy.http.unknownTenant` is `404` (default) or `403`. Both carry the code `tenant.unavailable` and the same body for every reason.
3. Log the reason on the server. Subclass `TenantMiddleware`, override `admit()`, and register the subclass in its place.

```ts sample
import { DI, NewInstance } from '@spinajs/di';
import type { IMiddlewareContext } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { principalKey } from '@spinajs/principal';
import { TenantUnavailable } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import { TenantMiddleware, TenantRefused, httpSource } from '@spinajs/tenancy-http';

/** The app's config file. */
export default {
  http: { routes: { middlewares: ['TenantMiddleware'] } },
  tenancy: {
    http: {
      resolvers: ['subdomain', 'header', 'principal'],
      baseDomains: ['app.example.com'],
      unknownTenant: 404,
    },
  },
};

@NewInstance()
export class AuditedTenantMiddleware extends TenantMiddleware {
  @Logger('tenancy')
  protected Log!: Log;

  protected override async admit(ctx: IMiddlewareContext): Promise<TenantRecord> {
    try {
      return await super.admit(ctx);
    } catch (err) {
      if (err instanceof TenantRefused) {
        const { host, principal } = httpSource(ctx);
        const reason = err.inner instanceof TenantUnavailable ? err.inner.reason : 'unknown';
        const caller = principal ? principalKey(principal) : 'none';
        this.Log.warn({ host, caller, reason, detail: err.inner instanceof Error ? err.inner.message : '' }, 'Tenant refused (${reason}) for ${caller} on ${host}');
      }
      throw err;
    }
  }
}

DI.register(AuditedTenantMiddleware).as(TenantMiddleware);
```

4. Check the outcomes in a test. `tenantResolvers()` and `resolveTenant()` run the chain on a request source you build, against the registry and the access rule of a booted container. The results below assume the configuration above and the tenants `acme` and `globex` in the registry.

```ts sample
import type { Principal } from '@spinajs/principal';
import { TenantUnavailable } from '@spinajs/tenancy';
import { resolveTenant, tenantResolvers } from '@spinajs/tenancy-http';

export const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'token', attributes: { tenants: ['acme'] } };

export async function tenantFor(host: string, headers: Record<string, string>, principal?: Principal): Promise<string> {
  const chain = await tenantResolvers(['subdomain', 'header', 'principal']);
  try {
    const tenant = await resolveTenant(chain, { host, headers, params: {}, principal, session: undefined });
    return tenant?.id ?? 'no tenant named';
  } catch (err) {
    if (err instanceof TenantUnavailable) return `refused: ${err.reason}`;
    throw err;
  }
}

// tenantFor('acme.app.example.com', { 'x-tenant': 'globex' }, alice)  -> 'acme': the host decides first
// tenantFor('globex.app.example.com', {}, alice)                       -> 'refused: forbidden'
// tenantFor('api.example.com', { 'x-tenant': 'globex' }, alice)        -> 'refused: forbidden'
// tenantFor('api.example.com', { 'x-tenant': 'globex' })               -> 'no tenant named': the header needs a signed-in caller
```

Over HTTP, each refused case answers 404 with `{ status: 404, code: 'tenant.unavailable', detail: 'Not found' }`, and the log holds the reason, for example `Tenant refused (forbidden) for user:alice on globex.app.example.com`.

## How it works

1. The first resolver that names a tenant decides; a later one cannot override it, so a header never beats the host.
2. `admitTenant` refuses a tenant that is not in the registry (`'unknown'`), not active (`'inactive'`), or closed to the principal (`'forbidden'`). An authenticated principal is checked with `TenantAccess.canEnter()`, any other with `TenantAccess.admitsVisitor()`.
3. For a principal that came from a session, `TenantMiddleware` also checks the tenant the session is bound to (`principal.authn.tenant`). A session bound to another tenant, to all tenants or to none is refused as `'forbidden'`.
4. `admit()` wraps every refusal, and a request that names no tenant, in `TenantRefused` with the status from `tenancy.http.unknownTenant`; the reason stays in `inner`. A registry or rule failure is not a refusal: it is thrown as itself and answered 500.

Detail: [The refusal](../02-tenant-middleware.md#the-refusal) and [Sessions and API tokens bound to a tenant](../02-tenant-middleware.md#sessions-and-api-tokens-bound-to-a-tenant).

## Variations

- **Close a tenant to anonymous visitors.** By default an anonymous principal is admitted on a host or path that names the tenant; what it may do there is up to the policies. Override `TenantAccess.admitsVisitor()` to refuse it: [Control who may enter a tenant](../../tenancy/recipes/03-control-who-may-enter.md).
- **403 instead of 404.** `tenancy.http.unknownTenant: 403` answers `Forbidden` with the same code. Socket handshakes follow the same key ([Tenant of a socket connection](../03-sockets.md)).
- **Count refusals.** Rate limits already key by the admitted tenant. To spot a caller probing tenants, count the `'forbidden'` refusals per caller in the `admit()` override above.

## Pitfalls

- **No principal, no check.** Without `@spinajs/authz-http`, or with `authz.principals.anonymous.enabled: false`, an unauthenticated request carries no principal, and `admitTenant` admits it to every active tenant a host or path names. Install authz-http, or require authentication on those routes.
- **Signing in outside the tenant.** A session issued on a `@NoTenant()` route (a login at `app.example.com`) is bound to no tenant and is refused on every tenant route. Sign users in on the tenant's host, or bind the session with a tenant switcher (see [Sessions and API tokens bound to a tenant](../02-tenant-middleware.md#sessions-and-api-tokens-bound-to-a-tenant)).
- **Telling the client why.** Do not throw your own error with the reason from `admit()`: a different answer for "not a member" than for "does not exist" tells a caller which tenants exist.
- **Checking membership in the action.** A tenant read from a header or parameter in the action skips the admission. Read `requireTenant()`; the middleware has already checked it.
- **Registering the subclass too late.** `DI.register(...).as(TenantMiddleware)` must run before the controllers resolve, or the routes keep the shipped middleware.

## See also

- [`TenantMiddleware` and route declarations](../02-tenant-middleware.md)
- [Tenant resolvers and the request source](../01-tenant-resolvers.md)
- [Control who may enter a tenant](../../tenancy/recipes/03-control-who-may-enter.md)
- [Choose how a request names its tenant](01-choose-how-requests-name-their-tenant.md)
