# `@spinajs/tenancy-cache`

Puts the tenant of the current [`@spinajs/tenancy`](../tenancy/README.md) scope into every key of [`@spinajs/cache`](../cache/README.md). Two tenants never read each other's cached value, and code that runs across all tenants caches nothing. It also carries tenant changes to every process over the cache's tag bus, so a suspended tenant is refused everywhere as soon as the bus delivers. Importing the package is the whole setup.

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

## Tenant changes on every process

`@spinajs/tenancy` keeps a cache of the tenant registry in each process (`tenancy.registryCacheMs`, default 5 s). A change is announced with `tenantChanged(id)` on the `TenantChangeBus`; `@spinajs/tenancy-orm` does it after every state move, provision, suspension and settings write. This package registers `TagBusTenantChangeBus`, which:

1. makes the registry cache of this process forget the tenant at once;
2. bumps the tag `tenancy:registry:<id>` (`tenancy:registry:*` for `tenantChanged()`) in every cache of this process and publishes the bump on the cache's tag bus, remembering its stamp;
3. turns every `tenancy:registry:*` bump the bus delivers from another process into the same change; its own bump, coming back, is recognised by its stamp and skipped.

| Cache bus | Other processes forget the tenant |
| --- | --- |
| `InProcessTagBus` (`@spinajs/cache` alone) | not before `tenancy.registryCacheMs` |
| a bus that reaches other processes (named in `cache.bus`, or ranked first by its package) | when the bump arrives; a lost bump leaves `tenancy.registryCacheMs` as the bound |

- A bus failure is counted (`cache.error`, `op: 'publish'`), logged and never fails the change: this process is correct, the others see the change after `tenancy.registryCacheMs`. A failed publish is not sent again.
- A cache that does not answer within 5 seconds counts as a failure too: `tenantChanged` resolves, and the late work goes on. The first tenant lookup of a process waits at most 5 seconds for the cache; past that the bus starts without it and retries.
- The bus shortens the time a changed tenant is still served from a registry cache; `tenancy.registryCacheMs` stays the bound whenever a delivery is lost (a failed publish, a message that never arrived). Do not raise it because this package is installed.
- When the bus reports that deliveries may have been lost (`TagBus.onGap`: `RedisTagBus` after every subscription, the first included), this process forgets the record of every tenant once. The settings it holds are not read again by that; they wait for `tenancy.registryCacheMs`.
- When the cache cannot be resolved (not started yet, or a `cache.bus` naming no registered bus), the bus logs a warning, reaches this process only and tries again every 5 seconds; it listens as soon as the cache resolves, and then makes this process forget every tenant once, because it may have missed changes. The cache's own first use throws the configuration error.
- Call `tenantChanged(id)` after the write is committed. Announced inside an open transaction, the change is heard before the new row is visible: a lookup made in between caches the old record again for up to `tenancy.registryCacheMs`.
- An entry your code tags with `tenantChangeTag(id)` is dropped by the same change, in every cache the changing process has used and in every process the bus reaches. An entry in a store shared between processes that the changing process never used (a CLI command that only suspends a tenant) is dropped when another process that uses that cache hears the change; with the in-process bus it stays until its time limit. `tenantChanged()` without an id bumps `tenantChangeTag()` only: tag an entry with both when a change of every tenant must drop it too.

```ts sample
import { cache } from '@spinajs/cache';
import { tenantChanged } from '@spinajs/tenancy';
import { tenantChangeTag } from '@spinajs/tenancy-cache';

export async function planOf(tenant: string, load: () => Promise<string>): Promise<string> {
  return cache().wrap(`plan:${tenant}`, { ttl: '10m', tags: [tenantChangeTag(tenant)] }, load);
}

// Called by a control-plane webhook after it changed the tenant.
export async function onTenantChanged(tenant: string): Promise<void> {
  await tenantChanged(tenant);
}
```
## Recipes

Task-first guides: [tenancy-cache recipes](recipes/README.md).

## Related packages

- [`@spinajs/cache`](../cache/README.md): named caches, tags, the `CacheScope` port.
- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope, `runInTenant`, `runAcrossTenants`, `tenantScope`.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): the same scope on every span.
