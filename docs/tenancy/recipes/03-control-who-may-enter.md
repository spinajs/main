# Control who may enter a tenant

A user signed in to `acme` must not reach `globex` by changing a host name or a header. `admitTenant(proposal, principal)` asks a `TenantAccess` rule before it returns the tenant. Replace the rule to decide membership your way, and to close a tenant to visitors who are not signed in.

## When to use

- Membership is kept somewhere other than the principal's `attributes.tenants` (a membership table, an identity provider's groups).
- Support or operations staff must enter every tenant.
- Some tenants have no public pages, so anonymous visitors must be refused.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/principal` (the `Principal` type), `@spinajs/di`, `@spinajs/configuration`
- Config key: `tenancy.access`, the class name of the rule. The default is `PrincipalAttributeTenantAccess`, or `AuthzTenantAccess` when `@spinajs/tenancy-orm/authz` is imported.

## Steps

1. Extend `TenantAccess` and register the class with `@Injectable(TenantAccess)`.
2. Implement `canEnter(principal, tenant)`: is this authenticated principal a member of the tenant.
3. Override `admitsVisitor(principal, tenant)` when a tenant must be closed to principals that are not authenticated (anonymous, `UNATTENDED`). The default admits them.
4. Set `tenancy.access` to the class name.
5. Pass the principal to `admitTenant`, and map `TenantUnavailable` to your transport's answer.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { Principal } from '@spinajs/principal';
import { TenantAccess, TenantUnavailable, admitTenant, runInTenant } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';

// Stands in for a membership table.
const MEMBERS = new Map<string, ReadonlySet<string>>([
  ['acme', new Set(['alice', 'bob'])],
  ['globex', new Set(['carol'])],
]);

@Injectable(TenantAccess)
export class MembershipTenantAccess extends TenantAccess {
  public async canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    const roles = principal.attributes.roles;
    if (Array.isArray(roles) && roles.includes('support')) return true;
    return MEMBERS.get(tenant.id)?.has(principal.id) ?? false;
  }

  // Tenants on the 'private' plan have no public pages.
  public override async admitsVisitor(_principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return tenant.settings.plan !== 'private';
  }
}

export class AccessConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      tenancy: {
        access: 'MembershipTenantAccess',
        tenants: [
          { id: 'acme', domains: ['shop.acme.example'] },
          { id: 'globex', domains: ['globex.example'], settings: { plan: 'private' } },
        ],
      },
    };
  }
}

DI.register(AccessConfiguration).as(Configuration);

const STATUS: Record<TenantUnavailable['reason'], number> = { unknown: 404, inactive: 404, forbidden: 403 };

export async function openDashboard(host: string, principal: Principal): Promise<{ status: number; body: string }> {
  try {
    const tenant = await admitTenant({ domain: host }, principal);
    const body = await runInTenant(tenant.id, async () => `dashboard of ${tenant.name}`);
    return { status: 200, body };
  } catch (err) {
    if (err instanceof TenantUnavailable) return { status: STATUS[err.reason], body: err.message };
    throw err;
  }
}
```

With this rule, `alice` gets the acme dashboard and a 403 on `globex.example` ("user:alice may not enter tenant "globex""); an anonymous visitor gets acme's public pages and a 403 on globex.

## How it works

`admitTenant(proposal, principal?)`:

1. Looks the proposal up in the cached registry (an id, `{ slug }` or `{ domain }`). Not found: `TenantUnavailable` with `reason: 'unknown'`.
2. State other than `'active'`: `reason: 'inactive'`.
3. A principal with `authenticated === true` is checked with `canEnter`; any other principal with `admitsVisitor`. `false`: `reason: 'forbidden'`.
4. No principal: neither is asked. The queue, scheduler and CLI hooks admit this way, as the tenant there comes from the app's own data, not from a client.

The rule is resolved once per container from `tenancy.access`. Full detail: [Tenant admission and access](../04-admission-and-access.md).

## Variations

- **Keep the default rule and add to it.** Extend `PrincipalAttributeTenantAccess` (members listed in `principal.attributes.tenants`) and call `super.canEnter(principal, tenant)` after your own checks.
- **Let authz decide.** Import `@spinajs/tenancy-orm/authz`: `AuthzTenantAccess` becomes the default and asks authz for `tenant:enter` on `tenant:<id>`. See [Tenants in authz](../../tenancy-orm/10-authz.md).
- **HTTP.** [`@spinajs/tenancy-http`](../../tenancy-http/02-tenant-middleware.md) calls `admitTenant` with the request's principal and answers every refusal with the status in `tenancy.http.unknownTenant` (404 or 403).
- **Propose the tenant from your own source.** Extend `TenantResolver` (`trusted` and `resolve(source)`) to read a tenant from a message or argument, then admit what it proposes. Honour an untrusted resolver (a source the client sets freely) only for an authenticated principal.

## Pitfalls

- **Implementing only `canEnter` and expecting visitors to be refused.** Anonymous principals go to `admitsVisitor`, which admits by default.
- **A rule that throws.** `admitTenant` rejects with that error rather than a refusal; over HTTP that is a 500. Return `false` for "no".
- **Code running as `SYSTEM`.** `SYSTEM` is authenticated and has no `attributes.tenants`, so the default rule refuses it. Call `admitTenant` without a principal for system work.
- **Registering the rule after the first tenancy call.** Import the module before the first `admitTenant`, `tenantRegistry`, `tenantAccess` or `forEachTenant` call.

## See also

- [Tenant admission and access](../04-admission-and-access.md)
- [Run work inside a tenant](01-run-work-in-a-tenant.md)
- [Load tenants from your own database or service](02-load-tenants-from-your-store.md)
