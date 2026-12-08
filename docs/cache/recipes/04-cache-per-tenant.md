# Cache per tenant

In a multi-tenant app, `settings:billing` holds a different value for every tenant. Instead of putting the tenant into every key by hand, register a `CacheScope`: its segments are added to every key of every cache, so two tenants never share an entry. A scope can also turn caching off for a call.

## When to use

- One code path serves many tenants, and cached values differ per tenant.
- A key must never be shared by mistake, also when a developer forgets the tenant in a new key.
- Some calls must never be cached, for example code that runs across all tenants.

## What you need

- Packages: `@spinajs/cache`, `@spinajs/di`, and `@spinajs/tenancy` for the tenant of the current call (see [Tenant scope](../../tenancy/01-tenant-scope.md)).

## Steps

1. Extend `CacheScope` and return the key segments of the current call from `segments()`. Return `null` to turn caching off for the call.
2. Register the class under `CacheScope`, in the root container: the `CacheService` reads the scopes of its own container on every cache call.
3. Write keys without the tenant. Run the code inside the tenant's scope.

```ts sample
import { anyTag, cache, CacheScope } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { runInTenant, tenantScope } from '@spinajs/tenancy';

class TenantCacheScope extends CacheScope {
  public segments(): readonly string[] | null {
    const scope = tenantScope();
    if (scope === undefined) {
      return [];
    }
    // A cross-tenant run (runAcrossTenants) is not cached at all.
    return scope.kind === 'tenant' ? [scope.tenant.id] : null;
  }
}

DI.register(TenantCacheScope).as(CacheScope);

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
- A scope that returns `null` turns caching off for that call:

  | Call | With a `null` scope |
  | --- | --- |
  | `wrap` | Runs `compute()`, stores nothing |
  | `get` | `undefined` |
  | `set` | Stores nothing |
  | `lookup` | A miss whose `fill` stores nothing |
  | `delete` | Removes nothing |

See [Scope](../README.md#scope) for the full rules.

## Variations

- **Invalidate one tenant only.** Tags are not scoped: `anyTag('tenant_setting')` above drops the value of every tenant, which costs misses and never shares a value. To drop only one tenant's values, add a tag of your own that holds the tenant, such as `` `tenant_setting@${tenantId}` ``, and invalidate that one.
- **Several scopes.** Register one scope per concern, for example a tenant scope and a locale scope. Each adds its own segments.
- **Whole HTTP replies.** `@ResponseCache({ scope: 'tenant', ... })` of `@spinajs/cache-http` needs something that puts the tenant into the key; a registered `CacheScope` is one of them. See [`@spinajs/cache-http`](../../cache-http/README.md#the-key).

## Pitfalls

- **Renaming the scope class changes every key.** The class name is part of the key, so entries under the old name are no longer found; they end with their `ttl`.
- **A scope reads ambient state only.** It is resolved from the container, not per request: read the tenant from the async context (`tenantScope()`), not from a field set by the last caller.
- **No scope is not the cross-tenant scope.** In the sample, code outside any tenant scope caches under no tenant segment, shared by every such caller. Return `null` there too if such code should not cache.
- **`@spinajs/tenancy` registers no `CacheScope` of its own.** Register one as above.

## See also

- [Scope](../README.md#scope)
- [Tenant scope](../../tenancy/01-tenant-scope.md)
- [Invalidate cached values when data changes](02-invalidate-on-change.md)
