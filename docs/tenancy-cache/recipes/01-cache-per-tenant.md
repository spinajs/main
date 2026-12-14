# Cache per tenant with one import

In a multi-tenant app, `settings:billing` holds a different value for every tenant. Import `@spinajs/tenancy-cache` once: every key of every cache then carries the tenant of the current scope, so two tenants never read each other's entry, and code that runs across all tenants caches nothing.

## When to use

- One code path serves many tenants, and the cached values differ per tenant.
- A key must never be shared by mistake, also when a developer forgets the tenant in a new key.
- Cached replies of `@spinajs/cache-http` and cached ORM reads must be kept apart per tenant as well.

## What you need

- Packages: `@spinajs/tenancy-cache`, `@spinajs/cache`, `@spinajs/tenancy`
- Code that runs in a tenant scope: the action of a tenant route (`@spinajs/tenancy-http`), a tenant queue job or scheduled run, or `runInTenant`. See [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md).

## Steps

1. Import `@spinajs/tenancy-cache` once, in the module that boots the app. There is nothing to register and no configuration key.
2. Write keys without the tenant: `settings:billing`, not `settings:billing:${tenantId}`.
3. Call the cache inside the tenant's scope. To warm the cache of every tenant, run the same function through `forEachTenant`: each call runs inside one tenant and stores under it.

```ts sample
import '@spinajs/tenancy-cache';
import { cache } from '@spinajs/cache';
import { forEachTenant, requireTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TenantRunReport } from '@spinajs/tenancy';

interface BillingSettings {
  currency: string;
  vatRate: number;
}

const settingsTable = new Map<string, BillingSettings>([
  ['acme', { currency: 'EUR', vatRate: 0.23 }],
  ['globex', { currency: 'USD', vatRate: 0 }],
]);

async function loadBillingSettings(): Promise<BillingSettings> {
  const tenant = requireTenant();
  return settingsTable.get(tenant.id) ?? { currency: 'EUR', vatRate: 0 };
}

export function billingSettings(): Promise<BillingSettings> {
  return cache().wrap('settings:billing', { ttl: '15m' }, loadBillingSettings);
}

// Two entries under one key text: one stored under acme, one under globex.
export async function settingsOfTwoTenants(): Promise<BillingSettings[]> {
  return [await runInTenant('acme', billingSettings), await runInTenant('globex', billingSettings)];
}

export function warmEveryTenant(): Promise<TenantRunReport> {
  return runAcrossTenants('billing cache warm-up', () =>
    forEachTenant(async () => {
      await billingSettings();
    }),
  );
}
```

## How it works

Importing the package registers `TenantCacheScope` as a `CacheScope` of `@spinajs/cache`. On every `get`, `set`, `wrap`, `lookup` and `delete`, the cache asks it for key segments, and it answers from `tenantScope()`:

| Scope of the call | Segments | Store key of `cache().get('dashboard')` | Effect |
| --- | --- | --- | --- |
| One tenant (`runInTenant('acme', ...)`, a tenant route's action) | `['tenant:acme']` | `default/TenantCacheScope/1/tenant%3Aacme//dashboard` | Stored and read under acme only |
| All tenants (`runAcrossTenants(reason, ...)`, `--all-tenants`) | `null` | none | `wrap` computes every time, `get` answers `undefined`, `set` and `delete` do nothing |
| No scope (boot code, a global job) | `[]` | `default/TenantCacheScope/0//dashboard` | One space shared by every call without a scope |
| A store that cannot be read | `null` | none | Nothing is cached |

- In `warmEveryTenant`, `runAcrossTenants` alone would cache nothing. `forEachTenant` enters each tenant with `runInTenant`, so each call stores under its tenant.
- A `wrap` running for acme is never joined by globex: the two keys differ, so each tenant computes its own value.
- The same keys are used by everything built on `@spinajs/cache`: values your code stores, ORM query results and cached HTTP replies.

Full detail: [`@spinajs/tenancy-cache`](../README.md#how-it-works) and [Scope](../../cache/README.md#scope).

## Variations

- **Whole HTTP replies.** A `@ResponseCache` route of `@spinajs/cache-http` with `scope: 'tenant'` (and its required `sharedBecause`) fails its registration when nothing puts the tenant into the key. The `CacheScope` this package registers is one such thing. See [The key](../../cache-http/README.md#the-key).
- **A value that is the same for every tenant.** Inside a tenant it is stored once per tenant: one computation and one entry per tenant, never a wrong value. Code without a scope shares one space, but no tenant scope reads it, so a tenant cannot reach a value stored at boot.
- **Another scope next to the tenant.** Register a `CacheScope` of your own, for example for the locale. Each scope adds its own segments; see [Cache per tenant](../../cache/recipes/04-cache-per-tenant.md) for how to write one.

## Pitfalls

- **Caching in a route middleware's `onBefore` or `onAround`.** They run outside the request's store, also on a tenant route, so their entries land in the shared space of calls without a scope. Cache in the action, or run the call inside `ctx.storage` as shown in [Important behaviour](../README.md#important-behaviour).
- **Expecting a cross-tenant report to be cached.** Code under `runAcrossTenants` caches nothing. Cache per tenant inside `forEachTenant`, or keep the report's result outside the cache.
- **Old entries after installing the package.** Values cached before carry no tenant segment: they are missed once and end with their `ttl`.
- **Keeping a hand-written tenant `CacheScope`.** This package already registers one. Remove the scope you wrote before, for example from [Cache per tenant](../../cache/recipes/04-cache-per-tenant.md): every registered scope adds its own segments to every key.

## See also

- [`@spinajs/tenancy-cache`](../README.md)
- [Invalidate one tenant's cached values](02-invalidate-one-tenant.md)
- [Cache an expensive computation](../../cache/recipes/01-cache-a-computation.md)
- [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md)
