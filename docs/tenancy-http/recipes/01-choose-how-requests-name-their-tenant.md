# Choose how a request names its tenant

A request can name its tenant in its host (`acme.app.example.com`), in its path (`/orgs/acme/...`), in a header, or through the signed-in user. `tenancy.http.resolvers` lists the places to read, in order, and the first one that names a tenant decides. This recipe sets up one chain that serves a browser app on subdomains, a public API on one host, and integration scripts.

## When to use

- You are adding tenancy to an HTTP app and must decide where the tenant comes from.
- One app is reached in several ways (browser, API, scripts) and each carries the tenant differently.
- A client sends a tenant the server should not take on its word.

## What you need

- Packages: `@spinajs/tenancy-http`, `@spinajs/tenancy`, `@spinajs/http`
- A tenant registry that knows each tenant's id and slug: see [Load tenants from your own database or service](../../tenancy/recipes/02-load-tenants-from-your-store.md).
- For the `principal` and `header` resolvers: an authenticated principal in the request store, from `@spinajs/authn-http` or `@spinajs/authz-http`.

## Steps

1. Pick the resolvers for each way the app is reached. Leave out the ones you do not use: a resolver that is not listed cannot name a tenant.

| The tenant is in | Chain name | Reads | Names the tenant by | Asked for anonymous callers |
| --- | --- | --- | --- | --- |
| `acme.app.example.com` | `subdomain` | the host, one label below a `tenancy.http.baseDomains` entry | slug | yes |
| `shop.acme.example` | `domain` | any other host | domain | yes |
| `/orgs/acme/...` | `path` | the route parameter `tenancy.http.pathParam` | slug | yes |
| `X-Tenant: acme` | `header` | the header `tenancy.http.header` | id | **no** |
| the signed-in user | `principal` | `principal.attributes[tenancy.http.principalAttribute]` | id | no (authenticated only) |
| the session | `session` | the session data key `tenancy.http.sessionKey` | id | yes |

2. Order them. Put the sources a client cannot forge first (the host, the path), then the header, then the user's own tenant as the fallback.
3. Mount `TenantMiddleware` on every route, and mark the routes that need no tenant `@NoTenant()`.

```ts sample
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
import { requireTenant } from '@spinajs/tenancy';
import { NoTenant } from '@spinajs/tenancy-http';

/** The app's config file. */
export default {
  http: { routes: { middlewares: ['TenantMiddleware'] } },
  tenancy: {
    http: {
      resolvers: ['subdomain', 'path', 'header', 'principal'],
      baseDomains: ['app.example.com', 'api.example.com'],
      pathParam: 'org',
      header: 'X-Org',
    },
  },
};

@BasePath('orgs')
export class OrgProjectsController extends BaseController {
  // api.example.com/orgs/acme/projects runs in the tenant whose slug is acme
  @Get(':org/projects')
  public list(@Param() org: string) {
    return new Ok({ org, tenant: requireTenant().id });
  }
}

@BasePath('projects')
export class ProjectsController extends BaseController {
  // acme.app.example.com/projects: the subdomain decides.
  // api.example.com/projects: X-Org for a signed-in caller, else the caller's own tenant.
  @Get()
  public list() {
    return new Ok({ tenant: requireTenant().id });
  }
}

@BasePath('status')
export class StatusController extends BaseController {
  @NoTenant()
  @Get('health')
  public health() {
    return new Ok({ up: true });
  }
}
```

With that chain:

| Request | Caller | Resolver that decides | Tenant |
| --- | --- | --- | --- |
| `GET acme.app.example.com/projects` | anyone | `subdomain` | slug `acme` |
| `GET api.example.com/orgs/globex/projects` | anyone | `path` | slug `globex` |
| `GET api.example.com/projects` with `X-Org: globex` | signed-in member of `globex` | `header` | id `globex` |
| `GET api.example.com/projects` with `X-Org: globex` | anonymous | none: `header` is skipped and `principal` needs a signed-in user | refused, 404 |
| `GET api.example.com/projects` | user with `attributes.tenant: 'acme'`, a member of `acme` | `principal` | id `acme` |
| `GET api.example.com/status/health` | anyone | none asked | no tenant |

## How it works

`TenantMiddleware` builds the chain once per route at startup and walks it on every request, before the policy gate. A resolver marked untrusted (`header`) is skipped unless the principal is authenticated. The first resolver that proposes something hands its proposal to `admitTenant` of `@spinajs/tenancy`, which looks it up, checks the tenant is active and asks `TenantAccess` whether the principal may enter. A refusal answers 404 with the code `tenant.unavailable`; the chain does not fall through to the next resolver. The full flow is in [Tenant resolvers and the request source](../01-tenant-resolvers.md).

## Variations

- **Read the tenant from somewhere else.** An API key, a token claim the principal does not carry, a query parameter: extend `RequestTenantResolver`, name the class `<Name>TenantResolver`, and list `<name>` in the chain. A complete `ApiKeyTenantResolver` is on [Tenant resolvers](../01-tenant-resolvers.md#tenantresolver-custom-implementation).
- **Give every user a home tenant.** The `principal` resolver reads `attributes.tenant`. Put it there from the user record with a `PrincipalAttributeProvider`: see [Put user data on the principal](../../users/recipes/08-put-user-data-on-the-principal.md).
- **Sockets.** `import '@spinajs/tenancy-http/socket'` resolves the same chain in the socket handshake, with `auth.tenant` in place of the header. See [Tenant of a socket connection](../03-sockets.md).
- **Require a tenant on some controllers only.** Leave `http.routes.middlewares` alone and put `@TenantRoute()` on those controllers. A route without any declaration then runs with no tenant scope.

## Pitfalls

- **Expecting a later resolver to win.** On `acme.app.example.com/orgs/globex/projects`, `subdomain` decides first and the action runs in `acme`, whatever the path says. Do not trust a tenant read from the path or the body in the action: read `requireTenant()`.
- **Mixing slugs and ids.** `subdomain` and `path` name the tenant by its slug, `header`, `principal` and `session` by its id. Keep slug and id equal, or tell your clients which one each place expects.
- **A header that names the tenant for anonymous callers.** `header` is never asked for them. Do not work around it with a trusted copy of the header resolver: anyone could then pick any tenant.
- **A path parameter with another name.** `path` reads only the parameter named in `tenancy.http.pathParam` (default `tenant`). A route written as `:org` needs `pathParam: 'org'`.
- **Host resolvers that never answer.** While `tenancy.http.baseDomains` is empty, `subdomain` and `domain` propose nothing.

## See also

- [Tenant resolvers and the request source](../01-tenant-resolvers.md)
- [`TenantMiddleware` and route declarations](../02-tenant-middleware.md)
- [Configuration](../04-configuration.md)
- [Serve tenants on subdomains and their own domains](02-serve-tenants-on-their-own-domains.md)
- [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md)
