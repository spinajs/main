# Cache per tenant

In a multi-tenant app, `settings:billing` holds a different value for every tenant. Instead of putting the tenant into every key by hand, import `@spinajs/tenancy-cache`: it registers a `CacheScope` whose segments are added to every key of every cache, so two tenants never share an entry. The same scope turns caching off for code that runs across all tenants.

## When to use

- One code path serves many tenants, and cached values differ per tenant.
- A key must never be shared by mistake, also when a developer forgets the tenant in a new key.
- Some calls must never be cached, for example code that runs across all tenants.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/tenancy-cache`, and `@spinajs/tenancy` for the tenant of the current call (see [Tenant scope](../../tenancy/01-tenant-scope.md)).

## Steps

1. Import `@spinajs/tenancy-cache` once, in the module that boots the app. It registers `TenantCacheScope` under `CacheScope`; there is nothing to configure.
2. Write keys without the tenant.
3. Run the code inside the tenant's scope: a tenant route's action, a tenant queue job, or `runInTenant`.

```ts sample
import '@spinajs/tenancy-cache';
import { anyTag, cache } from '@spinajs/cache';
import { runInTenant } from '@spinajs/tenancy';

interface BillingSettings {
  currency: string;
  vatRate: number;
}

async function loadBillingSettings(): Promise<BillingSettings> {
  return { currency: 'EUR', vatRate: 0.23 };
}

export function billingSettings(): Promise<BillingSettings> {
  return cache().wrap('settings:billing', { ttl: '15m', tags: [anyTag('tenant_setting')] }, loadBillingSettings);
}

// Two entries: one under acme, one under globex.
export async function warmUp(): Promise<void> {
  await runInTenant('acme', billingSettings);
  await runInTenant('globex', billingSettings);
}
```

## How it works

- On every call, the cache resolves every registered `CacheScope` and orders them by class name, so a key is the same in every process.
- The key holds each scope's class name, the count of its segments and the segments. Two scopes never produce the same key, and neither do two processes that register different scopes.
- `TenantCacheScope` answers `['tenant:<id>']` inside one tenant, `[]` without a scope (one space shared by every such call, which no tenant reads), and `null` across all tenants.
- A scope that returns `null` turns caching off for that call:

  | Call | With a `null` scope |
  | --- | --- |
  | `wrap` | Runs `compute()`, stores nothing |
  | `get` | `undefined` |
  | `set` | Stores nothing |
  | `lookup` | A miss whose `fill` stores nothing |
  | `delete` | Removes nothing |

See [Scope](../README.md#scope) for the full rules and [`@spinajs/tenancy-cache`](../../tenancy-cache/README.md) for the tenant scope's keys and behaviour.

## Variations

- **Invalidate one tenant only.** Tags are not scoped: `anyTag('tenant_setting')` above drops the value of every tenant, which costs misses and never shares a value. To drop only one tenant's values, add a tag of your own that holds the tenant, such as `` `tenant_setting@${tenantId}` ``, and invalidate that one.
- **A scope of your own.** An app that keeps its tenant without `@spinajs/tenancy`, or that keys by another concern such as a locale, extends `CacheScope` and registers it in the root container: the `CacheService` reads the scopes of its own container and of its ancestors on every cache call. A scope registered in a child container counts only when that child has a `CacheService` of its own (`child({ isolateSingletons: true })`). A scope is resolved from the container, not per request, so it reads ambient state, not a field set by the last caller:

  ```ts sample
  import { AsyncLocalStorage } from 'node:async_hooks';
  import { CacheScope } from '@spinajs/cache';
  import { DI } from '@spinajs/di';

  export const regionContext = new AsyncLocalStorage<{ region: string }>();

  class RegionCacheScope extends CacheScope {
    public segments(): readonly string[] | null {
      const context = regionContext.getStore();
      // Outside a region context nothing is cached.
      return context === undefined ? null : [`region:${context.region}`];
    }
  }

  DI.register(RegionCacheScope).as(CacheScope);
  ```

- **Whole HTTP replies.** `@ResponseCache({ scope: 'tenant', ... })` of `@spinajs/cache-http` needs something that puts the tenant into the key; a registered `CacheScope` is one of them. See [`@spinajs/cache-http`](../../cache-http/README.md#the-key).

## Pitfalls

- **Keeping a hand-written tenant scope next to `@spinajs/tenancy-cache`.** Every registered scope adds its own segments, so the tenant lands in every key twice. Remove your own tenant scope when you install the package.
- **Renaming a scope class changes every key.** The class name is part of the key, so entries under the old name are no longer found; they end with their `ttl`.
- **No scope is not the cross-tenant scope.** Code outside any tenant scope caches in one space shared by every such caller; code under `runAcrossTenants` caches nothing.
- **Caching in a route middleware's `onBefore` or `onAround`.** They run outside the request's store, so their entries carry no tenant. See [Important behaviour](../../tenancy-cache/README.md#important-behaviour).

## See also

- [`@spinajs/tenancy-cache`](../../tenancy-cache/README.md)
- [Scope](../README.md#scope)
- [Tenant scope](../../tenancy/01-tenant-scope.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
