# Drop cached decisions on every process when access changes

Each process caches authorization decisions in memory. When an admin revokes a role on process A, process B keeps allowing until its cached decision expires. `MessageBusChangeBus` sends every authorization change over the [message bus](../../message-bus/README.md), so every process it reaches drops the decisions the change names.

## When to use

- The app runs as several processes or containers behind a load balancer, and a revoked role must stop working on all of them.
- The app already uses Redis or a database with `@spinajs/cache`, and you do not want a message broker only for authorization changes.

## What you need

- Packages: `@spinajs/authz-cache`, `@spinajs/authz` with a model (here `@spinajs/authz-rbac`), and a message transport that reaches the other processes: here `RedisMessageTransport` of `@spinajs/cache-redis`.
- Changes made through `AuthzAdmin` ([Grant and revoke access at runtime](../../authz/recipes/08-change-access-at-runtime.md)).

## Steps

1. Import the packages in the entry of **every** process that reads or changes authorization data, before the authz domains boot. The import registers `MessageBusChangeBus` as a `ChangeBus` and `RedisMessageTransport` as a `MessageTransport`.
2. Name the change bus in the configuration that all processes share: `authz.bus.service`. The only transport package is used without a setting. With `@spinajs/cache-orm` installed too, also set `messageBus.transport` to `RedisMessageTransport`: the application does not start without it.
3. After boot, check that the root domain uses `MessageBusChangeBus`. A misspelt key counts as unset, and the process silently takes the last registered bus. A process that missed the import does not get this far: with the key set, its boot fails with `AuthzConfigError`.

```ts sample
export default {
  authz: {
    bus: { service: 'MessageBusChangeBus' },
  },
  cache: {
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
import { MessageBusChangeBus } from '@spinajs/authz-cache';

export async function bootAuthz(): Promise<void> {
  await DI.resolve(AuthzService);
  const domains = await DI.resolve(AuthzDomains);
  if (!(domains instanceof DefaultAuthzDomains) || !(domains.bus('root') instanceof MessageBusChangeBus)) {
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

1. After its commit, `AuthzAdmin` calls `MessageBusChangeBus.publish(change)`.
2. The bus hands the change to this process's subscribers at once: every domain it concerns drops the cached decisions its tags name.
3. It writes each change tag as `authz:<domain>:change:<tag>` and each decision tag (from `invalidationTags`) as `authz:<domain>:<tag>`, and publishes them on the message bus. The caches of this process drop them too.
4. Every other process gets the tags, rebuilds one `AuthzChange` per domain and hands it to its domains. The publishing process skips its own message.

The decision cache itself stays in each process; only the change travels. The full flow, the tag format and the transport table are in the [package README](../README.md#how-it-works).

## Variations

- **The database instead of Redis.** Import `@spinajs/cache-orm` in place of `@spinajs/cache-redis`: `DbMessageTransport` carries the changes ([With `@spinajs/cache-orm`](../README.md#with-spinajscache-orm)).
- **Worker threads instead of processes.** With the `WorkerTransport` of [A transport for worker threads](../../message-bus/02-transports.md#a-transport-for-worker-threads), authorization changes reach every worker thread of the process.
- **A message broker instead of Redis or a database.** Write a [`MessageTransport`](../../message-bus/02-transports.md) that publishes to a topic every process subscribes to; `MessageBusChangeBus` stays as it is.

## Pitfalls

- **Without a transport package a change reaches one process.** The application starts and the message bus uses `InProcessTransport`: the change bus works, and no other process hears it.
- **One bus, in every process.** A process on another `ChangeBus` never hears the others. That happens when `authz.bus.service` is unset or misspelt, which is not reported, and the import is missing or another `ChangeBus` is registered later. The boot check above catches it.
- **Publish after the commit.** The publishing process delivers a change at once, also inside a transaction. Your own code that publishes on the `ChangeBus` must do so after its commit, or the process reloads the old state and keeps it.
- **A refused publish is not sent again.** The local process applied the change; the others keep the old decisions until `authz.cache.ttlSeconds` (60 s by default) and the model caches end ([What a missed change costs](../README.md#what-a-missed-change-costs)).
- **A Redis outage costs a reload.** Changes published while a process was cut off are lost for it. After the reconnect the message bus reports a [gap](../../message-bus/01-publish-and-listen.md#gaps), and every domain of the process drops its cached decisions and reloads its models.
- **Writes that bypass `AuthzAdmin` publish nothing.** A row written straight into the role or tuple tables reaches no process through any bus.

## See also

- [`@spinajs/authz-cache`](../README.md)
- [Caching and change propagation](../../authz/06-caching-and-change-propagation.md)
- [Messages over Redis pub/sub](../../cache-redis/02-message-transport.md)
- [Cache a per-user result that access changes drop](02-cache-per-user-results.md)
