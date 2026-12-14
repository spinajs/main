# Serve tenants on subdomains and their own domains

Every tenant gets `<slug>.app.example.com`, and a tenant on a paid plan can bring its own domain, `shop.acme.example`. The host decides the tenant, so the setup is about telling the app which hosts are its own, which belong to tenants, and which proxy may report the host.

## When to use

- A SaaS app gives each tenant a subdomain.
- Tenants point their own domains (CNAME) at your load balancer.
- The app runs behind a proxy or load balancer that forwards the original host in `X-Forwarded-Host`.

## What you need

- Packages: `@spinajs/tenancy-http`, `@spinajs/tenancy`, `@spinajs/http`, `@spinajs/configuration`, `@spinajs/exceptions`
- A tenant registry whose records carry `slug` and `domains`. With [`@spinajs/tenancy-orm`](../../tenancy-orm/01-tenant-table.md) they are columns of the `tenants` table; for your own store see [Load tenants from your own database or service](../../tenancy/recipes/02-load-tenants-from-your-store.md).

## Steps

1. List every host the app answers on itself in `tenancy.http.baseDomains`: the app domain, its `www.` variant, internal names and addresses that probes and other services use. Any host not listed and not one label below a listed one is looked up as a tenant's domain.
2. Put `domain` and `subdomain` first in the chain.
3. Set `http.trustProxy` to your proxies, so `X-Forwarded-Host` counts. Without it the tenant comes from the `Host` header the proxy sent.
4. Keep the health check and other probe routes `@NoTenant()`, so an address that is no tenant can reach them.

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { requireTenant } from '@spinajs/tenancy';
import { NoTenant } from '@spinajs/tenancy-http';

/** The app's config file. */
export default {
  http: {
    trustProxy: ['uniquelocal'],
    routes: { middlewares: ['TenantMiddleware'] },
  },
  tenancy: {
    registry: 'DbTenantRegistry',
    http: {
      resolvers: ['domain', 'subdomain', 'principal'],
      baseDomains: ['app.example.com', 'www.app.example.com', 'api.internal'],
    },
  },
};

@BasePath('store')
export class StoreController extends BaseController {
  // acme.app.example.com/store and shop.acme.example/store answer for the same tenant
  @Get()
  public home() {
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

5. Accept a tenant's custom domain only after checking it. `hostOf()` normalises what the user typed the way requests are read; `hostPlace()` tells you whether it collides with your own domains. After saving it, `invalidate()` the registry cache: an earlier request for that host left a remembered miss.

```ts sample
import { DI } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { tenantRegistry } from '@spinajs/tenancy';
import { hostOf, hostPlace } from '@spinajs/tenancy-http';

/** Writes the domain to the tenant's record in your store (a row of the tenants table, a control-plane call). */
export type SaveTenantDomain = (tenantId: string, domain: string) => Promise<void>;

export class CustomDomains {
  @Config('tenancy.http.baseDomains', { defaultValue: [] })
  protected BaseDomains: readonly string[];

  public async add(tenantId: string, input: string, save: SaveTenantDomain): Promise<string> {
    const domain = hostOf(input);
    if (domain === undefined || !domain.includes('.')) {
      throw new InvalidArgument(`"${input}" is not a domain`, 'domain');
    }
    // A base domain or one label below it is read by the subdomain resolver, never as a tenant domain.
    if (hostPlace(domain, this.BaseDomains) !== 'other') {
      throw new InvalidArgument(`${domain} belongs to the application`, 'domain');
    }
    const registry = await tenantRegistry();
    const owner = await registry.find({ domain });
    if (owner !== undefined && owner.id !== tenantId) {
      throw new InvalidArgument(`${domain} is already used by another tenant`, 'domain');
    }

    await save(tenantId, domain);
    registry.invalidate(tenantId);
    return domain;
  }
}

export async function addShopDomain(save: SaveTenantDomain): Promise<string> {
  const domains = await DI.resolve(CustomDomains);
  return domains.add('acme', 'Shop.Acme.Example.:443', save); // 'shop.acme.example'
}
```

## How it works

- `httpSource()` takes the host from `X-Forwarded-Host` when the TCP peer is a trusted proxy (by `http.trustProxy`, or `authn.http.trustProxy` with `@spinajs/authn-http`), else from `Host`. It drops the port and a trailing dot and lower-cases the name.
- `hostPlace(host, baseDomains)` places the host: `'base'` for a listed domain, `{ label }` for exactly one label below one, `'other'` for anything else.
- `subdomain` proposes `{ slug: label }`; `domain` proposes `{ domain: host }` for `'other'`. The registry looks the slug up in `slug` and the domain in `domains`.
- `admitTenant` refuses an unknown host or slug, or an inactive tenant, and `TenantMiddleware` answers 404 `tenant.unavailable` for each.

Detail: [Host](../01-tenant-resolvers.md#host) and [Client IP and trusted proxies](../../http/17-client-ip-and-trust-proxy.md).

## Variations

- **Both the apex and `www.` of a custom domain.** A tenant record lists every host it answers on: `domains: ['acme.example', 'www.acme.example']`. The domain resolver does no prefix stripping.
- **Subdomains only.** Leave `domain` out of the chain. Hosts that are neither base domains nor subdomains then propose nothing, and the next resolver is asked.
- **Check a host without a server.** `tenantResolvers()` and `resolveTenant()` take any `TenantRequestSource`, so a test or an admin command can ask which tenant a host maps to. See the example on [Tenant resolvers](../01-tenant-resolvers.md#check-which-tenant-a-request-names-in-a-test).
- **Sockets.** The handshake reads the host the same way, with the same proxy trust: [Tenant of a socket connection](../03-sockets.md).

## Pitfalls

- **A probe or internal service gets 404.** With `domain` in the chain, every host that is not listed is a tenant domain. A load balancer probing by IP, or a service calling `api.internal`, is refused on routes that require a tenant. List those hosts in `baseDomains`, or keep the probed routes `@NoTenant()`.
- **`www.app.example.com` becomes the tenant `www`.** One label below a base is a slug, unless that host is listed as a base domain too.
- **Two-level subdomains.** `eu.acme.app.example.com` is no slug: `subdomain` reads exactly one label. With `domain` in the chain it is then looked up as a tenant domain.
- **Trusting every peer.** A hop count in `http.trustProxy` trusts `X-Forwarded-Host` from any peer, so a client that reaches the app directly picks its host. List the proxies' addresses or ranges.
- **A new domain still refused.** The registry cache keeps misses for `tenancy.registryCacheMs`. Call `invalidate(tenantId)` from the code that saves the domain.

## See also

- [Tenant resolvers and the request source](../01-tenant-resolvers.md)
- [Configuration](../04-configuration.md)
- [Choose how a request names its tenant](01-choose-how-requests-name-their-tenant.md)
- [Load tenants from your own database or service](../../tenancy/recipes/02-load-tenants-from-your-store.md)
