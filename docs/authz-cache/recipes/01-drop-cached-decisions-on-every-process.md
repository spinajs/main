# Drop cached decisions on every process when access changes

Each process caches authorization decisions in memory. When an admin revokes a role on process A, process B keeps allowing until its cached decision expires. `TagBusChangeBus` sends every authorization change over the tag bus of `@spinajs/cache`, so every process the tag bus reaches drops the decisions the change names.

## When to use

- The app runs as several processes or containers behind a load balancer, and a revoked role must stop working on all of them.
- The app already shares a cache tag bus (for example Redis for `@spinajs/cache`) and you do not want a message broker only for authorization changes.

## What you need

- Packages: `@spinajs/authz-cache`, `@spinajs/authz` with a model (here `@spinajs/authz-rbac`), and a tag bus that reaches the other processes: `RedisTagBus` of `@spinajs/cache-redis`.
- Changes made through `AuthzAdmin` ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)).

## Steps

1. Import the packages in the entry of **every** process that reads or changes authorization data, before the authz domains boot. The import registers `TagBusChangeBus` as a `ChangeBus` and `RedisTagBus` as a `TagBus`.
2. Name both buses in the configuration that all processes share. `authz.bus.service` picks the change bus; `cache.bus` picks the tag bus it travels on.
3. After boot, check that the root domain uses `TagBusChangeBus`. A process that missed the import, or a misspelt key, silently falls back to another bus.

```ts sample
export default {
  authz: {
    bus: { service: 'TagBusChangeBus' },
  },
  cache: {
    bus: 'RedisTagBus',
    redis: { url: 'redis://redis:6379/0', keyPrefix: 'shop:cache:' },
  },
};
```

```ts sample
import '@spinajs/cache-redis';
import '@spinajs/authz-rbac';
import '@spinajs/authz-cache';
import { DI } from '@spinajs/di';
import { AuthzDomains, AuthzService, DefaultAuthzDomains } from '@spinajs/authz';
import { TagBusChangeBus } from '@spinajs/authz-cache';

export async function bootAuthz(): Promise<void> {
  await DI.resolve(AuthzService);
  const domains = await DI.resolve(AuthzDomains);
  if (!(domains instanceof DefaultAuthzDomains) || !(domains.bus('root') instanceof TagBusChangeBus)) {
    throw new Error('authz changes would not reach the other processes: import @spinajs/authz-cache and set authz.bus.service');
  }
}
```

4. Change access as usual. Nothing in the calling code changes: `AuthzAdmin` publishes on whatever bus the domain picked.

```ts sample
import { authz } from '@spinajs/authz';
import '@spinajs/authz-rbac';

// Runs on any one process; every other process drops this user's cached decisions within the bus delay.
export async function removeEditor(userId: string, projectId: string): Promise<void> {
  await authz()
    .admin()
    .execute(authz().current(), [{ kind: 'assignment.revokeWhere', scope: { type: 'project', id: projectId }, subject: { type: 'user', id: userId }, role: 'editor' }], {
      reason: 'removed from project',
    });
}
```

## How it works

1. After its commit, `AuthzAdmin` calls `TagBusChangeBus.publish(change)`.
2. The bus hands the change to this process's subscribers at once: every domain it concerns drops the cached decisions its tags name.
3. It writes each change tag as `authz:<domain>:change:<tag>` and each decision tag (from `invalidationTags`) as `authz:<domain>:<tag>`, stamps them, bumps them in this process's cache stores and publishes them on `CacheService.bus`.
4. Every other process gets the bumps, rebuilds one `AuthzChange` per domain and hands it to its domains. The echo on the publishing process is recognised by its stamps and skipped.

The decision cache itself stays in each process; only the change travels. The full flow, the tag format and the tag bus table are in the [package README](../README.md#how-it-works).

## Variations

- **Worker threads instead of processes.** `TagBusChangeBus` uses whatever bus `CacheService` uses. With the `WorkerTagBus` of [Invalidate cached values across worker threads](../../cache/recipes/05-invalidate-across-worker-threads.md), authorization changes reach every worker thread of the process.
- **A different listen retry.** When the cache cannot start, the bus retries listening every 5 seconds. Subclass it, override the protected `retryMs`, and name your class in `authz.bus.service`:

```ts sample
import { Injectable, Singleton } from '@spinajs/di';
import { ChangeBus } from '@spinajs/authz';
import { TagBusChangeBus } from '@spinajs/authz-cache';

@Singleton()
@Injectable(ChangeBus)
export class QuickRetryChangeBus extends TagBusChangeBus {
  protected override retryMs = 1000;
}
```

- **A broker instead of the tag bus.** `QueueChangeBus` of `@spinajs/authz-queue` carries the same changes over the queue ([Queue change bus](../../authz-queue/04-queue-change-bus.md)). Pick one of the two.

## Pitfalls

- **The default tag bus reaches one process.** With `cache.bus` unset and no package ranking another bus, `CacheService.bus` is `InProcessTagBus`: the change bus works, and no other process hears it.
- **One bus, in every process.** A process without the `@spinajs/authz-cache` import uses another `ChangeBus` and never hears the others. A misspelt key under `authz.bus` counts as unset and is not reported. The boot check above catches both.
- **Publish after the commit.** The publishing process delivers a change at once, also inside a transaction. Your own code that publishes on the `ChangeBus` must do so after its commit, or the process reloads the old state and keeps it.
- **A refused publish is not sent again.** The local process applied the change; the others keep the old decisions until `authz.cache.ttlSeconds` (60 s by default) and the model caches end ([What a missed change costs](../README.md#what-a-missed-change-costs)).
- **A tag bus reconnect does not re-sync decisions.** The bus drops every cached decision once, when it starts listening. When `RedisTagBus` reconnects later and reports a gap, `CacheService` drops its memory caches, but `TagBusChangeBus` does not listen to that gap: changes published during the outage are lost for the decision cache until `authz.cache.ttlSeconds`.
- **Writes that bypass `AuthzAdmin` publish nothing.** A row written straight into the role or tuple tables reaches no process through any bus.

## See also

- [`@spinajs/authz-cache`](../README.md)
- [Caching and change propagation](../../authz/06-caching-and-change-propagation.md)
- [Tag bus over Redis pub/sub](../../cache-redis/01-tag-bus.md)
- [Cache a per-user result that access changes drop](02-cache-per-user-results.md)
