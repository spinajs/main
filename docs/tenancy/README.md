# `@spinajs/tenancy`

The tenant scope of a SpinaJS application: which tenant the current request, message or job belongs to. It also holds the tenant registry, the access check that lets a principal enter a tenant, and a runner that visits every tenant.

It does **not** read tenants from HTTP requests or sockets: [`@spinajs/tenancy-http`](../tenancy-http/README.md) does that on top of this package. It does **not** filter database queries by tenant, and it depends on neither the ORM, `@spinajs/http` nor `@spinajs/authz`. No scope is **not** "all tenants": code that needs a tenant throws `TenantRequired` when none is set.

## Install

```sh
npm install @spinajs/tenancy
```

## Features

| Feature | What it does |
| --- | --- |
| [Tenant scope](01-tenant-scope.md) | `runInTenant`, `runAcrossTenants`, `tenantScope`, `currentTenant`, `requireTenant`; the `Tenant` key of the shared request store and the authz cache it drops |
| [Scope guards and entry-point glue](02-scope-guards-and-entry-points.md) | `onTenantScopeChange` guards that can refuse a change of scope; `applyTenantScope` for middleware that owns the request store |
| [Tenant registries](03-tenant-registries.md) | `TenantRegistry`, `ConfigTenantRegistry`, `MemoryTenantRegistry`, `ListedTenantRegistry`, the `CachedTenantRegistry` behind `tenantRegistry()`, `tenantChanged()` and the `TenantChangeBus` |
| [Tenant admission and access](04-admission-and-access.md) | `admitTenant` checks that a proposed tenant is known, active and open to the principal; the `TenantAccess` and `TenantResolver` ports |
| [Running across tenants](05-running-across-tenants.md) | `forEachTenant` runs a job once per tenant, each in its own scope, and reports the failures |
| [Scheduled runs in a tenant](08-scheduler.md) | `@spinajs/tenancy/scheduler`: a run of a tenant's schedule instance executes inside that tenant, a global run with no scope; a deleted tenant's instances and runs go with it |
| [Workflow instances in a tenant](10-workflow.md) | `@spinajs/tenancy/workflow`: an instance runs every activation in the tenant it was started in; who may signal, cancel or retry it |
| [Configuration](06-configuration.md) | Every `tenancy.*` key, its default and the configuration schema |
| [CLI commands in a tenant](07-cli.md) | `--tenant <id>` and `--all-tenants <reason>` on every `spinajs` command, through `@spinajs/tenancy/cli` |
| [Configuration overrides per tenant](08-configuration-overrides.md) | Inside a tenant, the configuration reads the branch `tenant:<id>`: the tenant's settings at the paths of `tenancy.config.overridable`; `loadTenantSettings`, `checkTenantSettings` |
| [Sessions of a deleted tenant](../tenancy-orm/08-export-and-delete.md#what-a-deletion-leaves) | `@spinajs/tenancy/sessions`: `TenantSessionsPart` ends every session bound to a tenant when the tenant is deleted |
| [Tokens of a deleted tenant](../tenancy-orm/08-export-and-delete.md#what-a-deletion-leaves) | `@spinajs/tenancy/tokens`: `TenantTokensPart` revokes every API token bound to a tenant when the tenant is deleted |
| [Files per tenant](09-files-per-tenant.md) | `fsTenant` of `@spinajs/tenancy/fs`: each tenant's files under its prefix of a backend, or on a provider of its own; `TenantFsGuard` and the storage rules checked at boot |

## Recipes

Step-by-step guides for common tasks, from running work inside a tenant to per-tenant jobs, settings and files: [tenancy recipes](recipes/README.md).

## Quick start

Two tenants listed in the configuration; a host name is admitted, and the work runs inside that tenant.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { admitTenant, requireTenant, runInTenant } from '@spinajs/tenancy';

export class ShopConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      tenancy: {
        tenants: [
          { id: 'acme', name: 'Acme Inc', domains: ['shop.acme.example'] },
          { id: 'globex', name: 'Globex', state: 'suspended' },
        ],
      },
    };
  }
}

DI.register(ShopConfiguration).as(Configuration);

export async function invoicePrefixFor(host: string): Promise<string> {
  // TenantUnavailable for an unknown host or a tenant that is not active
  const tenant = await admitTenant({ domain: host });
  return runInTenant(tenant.id, async () => `INV-${requireTenant().id.toUpperCase()}`);
}
```

## Related packages

- [`@spinajs/tenancy-http`](../tenancy-http/README.md): resolves the tenant of an HTTP request or a socket connection, admits it with `admitTenant` and writes the scope with `applyTenantScope`; reads `tenancy.http.*`.
- [`@spinajs/authz`](../authz/README.md): shares the request store; a new tenant scope starts with an empty authz request cache, and `runWithPrincipal` keeps the tenant. Decision records carry the scope as `tenant`: [`@spinajs/authz-orm`](../authz-orm/08-database-audit.md#authz_decision_log) stores it in `authz_decision_log.tenant`, `OtelDecisionLog` of `@spinajs/telemetry-otel` sends it as `spina.tenant.id`.
- [`@spinajs/log`](../log/README.md): log lines carry the scope as `Tenant`: the tenant id, or `*` for the cross-tenant scope.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): spans carry the scope as `spina.tenant.id`, the same way.
- [`@spinajs/audit`](../audit/README.md): audit events carry the scope as `tenant`, the same way.
- [`@spinajs/configuration`](../configuration/README.md): the `tenancy` schema and the config-selected registry and access check.
- [`@spinajs/di`](../di/README.md): the shared `AsyncLocalStorage` and the named registrations of `TenantRegistry` and `TenantAccess`.
- `@spinajs/principal`: the `Principal` that `TenantAccess.canEnter` and `admitTenant` receive.
