# `@spinajs/tenancy-cache`

Puts the tenant of the current [`@spinajs/tenancy`](../tenancy/README.md) scope into every key of [`@spinajs/cache`](../cache/README.md). Two tenants never read each other's cached value, and code that runs across all tenants caches nothing. It also carries tenant changes to every process over the [message bus](../message-bus/README.md), so a suspended tenant is refused everywhere as soon as the message arrives. Importing the package is the whole setup.

It does **not** decide the tenant: it reads the scope that `runInTenant`, `runAcrossTenants`, `@spinajs/tenancy-http` or the scheduler, workflow and CLI entry points set. No `cache.*` configuration key names a tenant.

## Install

```sh
npm install @spinajs/tenancy-cache
```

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

## Tenant changes on every process

`@spinajs/tenancy` keeps a cache of a [cacheable tenant registry](../tenancy/03-tenant-registries.md#shipped-registries), such as `DbTenantRegistry`, in each process (`tenancy.registryCacheMs`, default 5 s). A change is announced with `tenantChanged(id)` on the `TenantChangeBus`; `@spinajs/tenancy-orm` does it after every state move, provision, suspension and settings write. This package registers `MessageBusTenantChangeBus`, which:

1. makes the registry cache of this process forget the tenant at once;
2. publishes the tag `tenancy:registry:<id>` (`tenancy:registry:*` for `tenantChanged()`) on the message bus, which also drops the entries with that tag in every cache of this process;
3. turns every such tag that another process sends, or other code of this process, into the same change. The listeners of the `TenantChangeBus` in this process therefore hear their own change more than once.

| Message transport | Other processes forget the tenant |
| --- | --- |
| `InProcessTransport` (no transport package imported) | not before `tenancy.registryCacheMs` |
| `DbMessageTransport` of `@spinajs/cache-orm`, `RedisMessageTransport` of `@spinajs/cache-redis`, or your own | when the message arrives; a lost message leaves `tenancy.registryCacheMs` as the bound for the record |

Import one of the two and finish its setup: [the migration](../cache-orm/03-tag-log.md) of `@spinajs/cache-orm`, or [`cache.redis`](../cache-redis/README.md) for `@spinajs/cache-redis`. Without the table `cache_tag_log`, `@spinajs/cache-orm` warns once and a change stays in the process that made it. With both packages, set `messageBus.transport`: the application does not start without it, nor with a name that is not registered. See [Transports](../message-bus/02-transports.md) for which one to take.

- A message that the transport refuses never fails the change, except inside a transaction on PostgreSQL (see below). It is logged as an error and counted as `messageBus.publishFailed`; this process is correct, the others see the change after `tenancy.registryCacheMs`. It is not sent again.
- A process does not wait until it hears the others: its first tenant lookup is as fast as without the bus. As soon as it hears them, it forgets every tenant once, so a change it missed at the start is made up for. The message bus [keeps trying to listen](../message-bus/01-publish-and-listen.md#gaps).
- The bus shortens the time a changed tenant is still served from a registry cache; `tenancy.registryCacheMs` stays the bound whenever a message is lost. Do not raise it because this package is installed.
- Open sockets of a tenant that is no longer active end within 5 seconds in every process that hears the change. In a process that did not hear it, they end up to `tenancy.registryCacheMs` + 5 seconds later ([Sockets](../tenancy-http/03-sockets.md#sockets-of-a-tenant-that-is-no-longer-active)).
- That bound does not cover an open database connection of a tenant in [schema mode](../tenancy-orm/05-schema-mode.md). A process that lost the message about a deleted tenant, or about one that was given another schema, keeps the connection until it was unused for `tenancy.orm.idleCloseMs` (5 minutes by default), a gap makes the process check it, or the process ends. A tenant in constant use therefore stays on its old schema without a time limit.
- When messages may have been lost, for example after a reconnect, this process forgets the record of every tenant once; see [Gaps](../message-bus/01-publish-and-listen.md#gaps). The settings it holds are not read again by that; they wait for `tenancy.registryCacheMs`.
- Call `tenantChanged(id)` after the write is committed. `DbMessageTransport` also allows it inside an open transaction on its own connection: the other processes hear the change after the commit, and this process hears it at once and again after the commit. A message that cannot be written then costs that transaction on PostgreSQL: `tenantChanged` does not fail, the commit does ([why](../message-bus/02-transports.md#important-behaviour)). Announced inside a transaction on another connection, the change is heard before the new row is visible: a lookup made in between caches the old record again for up to `tenancy.registryCacheMs`.
- The services of `@spinajs/tenancy-orm` announce after the commit on the connection of the tenant table (`db.Aliases.tenancy`). When `cache.orm.tagLog.connection` is another one and you call them inside a transaction there, the message belongs to that transaction: after a rollback the tenant is changed, the other processes see it only after `tenancy.registryCacheMs`, and nothing is logged. Keep both on one connection, or do not call them inside a transaction on the other one ([why](../message-bus/02-transports.md#important-behaviour)).
- A change made during the shutdown reaches the other processes as long as the connection of the transport is open. With Redis, resolve `RedisCacheConnection` before the server ([Shutdown](../cache-redis/README.md#shutdown)); otherwise the connection closes first, and the change is logged and not sent.
- An entry your code tags with `tenantChangeTag(id)` is dropped by the same change, in every process the message reaches. A process that only changes the tenant, such as a CLI command, also drops it in a store that processes share. `tenantChanged()` without an id sends `tenantChangeTag()` only: tag an entry with both when a change of every tenant must drop it too.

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
- [`@spinajs/message-bus`](../message-bus/README.md): carries the tenant changes; its transports and gaps.
- [`@spinajs/tenancy`](../tenancy/README.md): the tenant scope, `runInTenant`, `runAcrossTenants`, `tenantScope`.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): the same scope on every span.
