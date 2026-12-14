# `@spinajs/tenancy-cache`

Puts the tenant of the current [`@spinajs/tenancy`](../tenancy/README.md) scope into every key of [`@spinajs/cache`](../cache/README.md). Two tenants never read each other's cached value, and code that runs across all tenants caches nothing. Importing the package is the whole setup.

It does **not** decide the tenant: it reads the scope that `runInTenant`, `runAcrossTenants`, `@spinajs/tenancy-http` or the scheduler, workflow and CLI entry points set. No `cache.*` configuration key names a tenant.

## Install

```sh
npm install @spinajs/tenancy-cache
```

## How it works

1. `import '@spinajs/tenancy-cache'` registers `TenantCacheScope` as a `CacheScope` of `@spinajs/cache`.
2. On every `get`, `set`, `wrap`, `lookup` and `delete`, `@spinajs/cache` asks each registered `CacheScope` for its key segments.
3. `TenantCacheScope` reads the scope with `tenantScope()` and answers:

| Scope of the call | Segments | Store key of `cache().get('dashboard')` | Effect |
| --- | --- | --- | --- |
| One tenant (`runInTenant('acme', ...)`, the action of a tenant route) | `['tenant:acme']` | `default/TenantCacheScope/1/tenant%3Aacme//dashboard` | the entry is stored and read under that tenant only |
| All tenants (`runAcrossTenants(reason, ...)`, `--all-tenants`) | `null` | none | nothing is cached: `wrap` computes every time, `get` answers `undefined`, `set` stores nothing |
| No scope (boot code, a global job, a route middleware's `onBefore`) | `[]` | `default/TenantCacheScope/0//dashboard` | one space shared by every call without a scope |
| A scope that cannot be read | `null` | none | nothing is cached |

The same holds for every user of `@spinajs/cache`: values your code stores, ORM query results and cached responses (`@spinajs/cache-http`).

## Important behaviour

- After installing the package, values cached before are missed once: their keys had no tenant segment.
- Calls with no tenant scope share one space. A value stored there is read by every other call without a scope, never inside a tenant; a value stored inside a tenant is never read without a scope.
- Only keys carry the tenant, not tags or tag versions. An invalidation of a tag made in one tenant also drops the other tenants' entries that carry the tag: they are computed again, never served from another tenant.
- A `null` from the scope is not an error: the call computes or misses, and stores nothing.
- Every tenant id is followed by `/` in the key. Code that ever selects one tenant's keys by prefix (a store listing, a script on a shared store) must end the prefix at that `/`: `default/TenantCacheScope/1/tenant%3Aacme` without it also starts the keys of `acme2`, `acme-2` and `acme_2`.
- The scope is the one in force at the moment of the cache call, read from the ambient store. Code that runs for a tenant without that store has **no scope, and its entries are shared by all tenants**. In `@spinajs/http` that is a route middleware's `onBefore` and `onAround`: they run outside the request's store, also on a tenant route (the action, `onAfter` and `onFinish` run inside it). Cache there only after entering the store, or cache in the action:

```ts
// in onBefore(ctx) or onAround(ctx, next) of a route middleware mounted after the tenant middleware
const plan = await DI.resolve(AsyncLocalStorage).run(ctx.storage, () => cache().wrap('plan', { ttl: '10m' }, loadPlan));
```

- Entries of a tenant are not dropped when the tenant is suspended or deleted: a refused tenant's requests never reach them, and they leave the store when their time limit ends.

## Quick start

```ts sample
import '@spinajs/tenancy-cache';
import { cache } from '@spinajs/cache';
import { runInTenant } from '@spinajs/tenancy';

export async function dashboardOf(tenant: string, load: () => Promise<string[]>): Promise<string[]> {
  // Stored under the tenant: another tenant's 'dashboard' is a different entry.
  return runInTenant(tenant, () => cache().wrap('dashboard', { ttl: '1m' }, load));
}
```

## Recipes

Task-first guides: [tenancy-cache recipes](recipes/README.md).

## Related packages

- [`@spinajs/cache`](../cache/README.md): named caches, tags, the `CacheScope` port.
- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope, `runInTenant`, `runAcrossTenants`, `tenantScope`.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): the same scope on every span.
