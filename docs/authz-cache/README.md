# `@spinajs/authz-cache`

Carries authorization changes between processes on the tag bus of [`@spinajs/cache`](../cache/README.md). A role, grant or policy changed on one process drops the cached decisions of every process that tag bus reaches. With `@spinajs/cache-orm` installed the tag bus is the tag log in the application's own database, so no message broker and no Redis are needed.

The decision cache does not move: each process keeps its own ([Caching and change propagation](../authz/06-caching-and-change-propagation.md)). This package changes only how a change reaches the other processes.

## Install

```sh
npm install @spinajs/authz-cache
```

Import it once in the entry of every process, before the authz domains boot, and name the bus:

```ts
import '@spinajs/authz-cache';
```

```ts
export default {
  authz: { bus: { service: 'TagBusChangeBus' } },
};
```

## How it works

Publishing, on the process that made the change:

1. `AuthzAdmin` publishes an `AuthzChange` (`domain?`, `tags`, `actor?`, `at`) after its commit; `@spinajs/authz-orm` does the same after a committed delete, move, soft delete, archive or rebuild of an `@AccessResource` row.
2. `TagBusChangeBus.publish(change)` hands it to this process's subscribers at once.
3. It writes the change as tag bus tags: each tag of the change as `authz:<domain>:change:<tag>`, and each decision tag that `invalidationTags` of `@spinajs/authz` maps them to as `authz:<domain>:<tag>`. A change without a domain, or with one that is not a domain name, uses `*` as its domain. A change with more than 1000 tags, or with a tag longer than 256 characters, travels as the single tag `*`.
4. It stamps one bump per tag, remembers the stamps, bumps the tags in this process's cache stores and publishes the bumps on `CacheService.bus`.

Receiving, on every process:

5. The tag bus delivers bumps. Bumps this process published are recognised by their stamps and skipped: its subscribers heard the change already.
6. The change tags of one delivery are grouped by domain. Each group becomes one `AuthzChange` with the tags as they were published, `at` set to the time it arrived and no `actor`.
7. Every authz domain the change concerns invalidates its decision caches and passes the tags to its models, as for a change made on this process.
8. The cache stores apply every bump, decision tags included, so a value cached with `@spinajs/cache` under the decision tags of the domain is dropped too. A change of a domain also concerns its child domains, and a change without a domain concerns every domain, but it bumps only its own `authz:<domain>:` (or `authz:*:`) tags. So a value that depends on the decisions of domain `d` must carry the decision tag for every domain of `AuthzDomains.lineage(d)` and for `*`, as shown under "Services and extension points".

```mermaid
sequenceDiagram
  participant Admin as AuthzAdmin (process A)
  participant BusA as TagBusChangeBus (A)
  participant Tags as CacheService.bus
  participant BusB as TagBusChangeBus (B)
  participant Domain as authz domain (B)
  Admin->>BusA: publish(change) after commit
  BusA->>BusA: deliver to A's subscribers
  BusA->>Tags: bumps authz:<d>:change:<tag>, authz:<d>:<decision tag>
  Tags->>BusA: echo, skipped by stamp
  Tags->>BusB: bumps
  BusB->>Domain: AuthzChange { domain, tags, at }
```

Which tag bus carries the changes is the choice of `@spinajs/cache`:

| Installed | `CacheService.bus` | A change reaches |
| --- | --- | --- |
| `@spinajs/cache` | `InProcessTagBus` | this process only |
| `@spinajs/cache-orm`, migrated | `DbTagBus` | every process on the same database, within `cache.orm.tagLog.pollMs` |
| any `TagBus` named by `cache.bus` | that bus | what that bus reaches |

## Cached access lists

The package registers `TagBusCacheTags`, the `AuthzCacheTags` of `@spinajs/authz`: it renders the tags of an access plan
as decision tags under the plan's domain, each of its ancestors and `*`, the domains whose changes reach it. Every change
`TagBusChangeBus` publishes that could change the plan bumps one of them. `@spinajs/authz-orm` puts the rendered tags into
the record an `.accessible()` statement leaves for a result cache
([what a filtered statement records](../authz-orm/01-access-lists.md#what-a-filtered-statement-records)).

```ts
const query = Task.query().accessible('task:read');
await query;
query.Context.principalReads?.authz;   // { kind: 'read', tags: ['authz:root:*', 'authz:*:*', 'authz:root:subject:user:alice', …], … }
```

It renders nothing unless the list's domain and every ancestor of it booted with `TagBusChangeBus` (`authz.bus.service`);
the record is then `uncached`, naming the reason, which a result cache asked to keep the rows reports.

## With `@spinajs/cache-orm`

`DbTagBus` is the tag bus as soon as `@spinajs/cache-orm` is installed and its migration has run ([the tag log](../cache-orm/03-tag-log.md)):

- `publish` appends one row per tag on `cache.orm.tagLog.connection`. Outside a transaction the rows commit at once, and the change reaches every other process on its next poll (`cache.orm.tagLog.pollMs`, default one second).
- Inside a transaction on that connection, the rows commit or roll back with it: other processes hear a change only once it has committed. The process that published still hears it at once. If the transaction stays open longer than `cache.orm.tagLog.lagWindowMs` (30 seconds) after the publish, the other processes' readers may pass it over.
- A process that starts listening hears every change committed after its subscription: its first read of the log reaches back `lagWindowMs`. Keep `lagWindowMs` well above `pollMs` plus the clock skew between hosts: rows carry the writer's clock and the cut-off is the reader's. The defaults, 30 s against 1 s, leave that room. Changes from before the subscription are covered by the local re-sync (see "Important behaviour").
- The change is durable once its rows are appended. The other processes do not learn of it if the process stops between the admin's commit and the append, or if the append fails. `@spinajs/cache-orm` counts a failed append as `cache.error`, `op: 'publish'`; this bus is not told. See "What a missed change costs".
- Without the `cache_tag_log` table (the migration has not run), nothing is appended and a change stays on the process that made it. `@spinajs/cache-orm` warns once per connection.

```ts
// two processes, one database: process B drops alice's decisions on its next poll
await admin.assign(actor, { subject: { type: 'user', id: 'alice' }, role: 'editor', scope: { type: 'project', id: '7' } });
```

## Configuration

The package has no key of its own.

| Key | Owner | Meaning here |
| --- | --- | --- |
| `authz.bus.service` | `@spinajs/authz` | `'TagBusChangeBus'` selects this bus. Unset, the last registered `ChangeBus` is used: this one when the package was imported last. |
| `cache.bus` | `@spinajs/cache` | The tag bus that carries the changes. |
| `authz.cache.ttlSeconds` | `@spinajs/authz` | How long a cached decision lives. A process that missed a change keeps the old answer at least that long: see "What a missed change costs". |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Change bus | `ChangeBus`, singleton, picked by `authz.bus.service` | `TagBusChangeBus` once named or imported last | `InProcessChangeBus` (`@spinajs/authz`), `QueueChangeBus` (`@spinajs/authz-queue`) | Subclass `TagBusChangeBus`: override the protected `retryMs` (listen retry delay) or `transport()` (where the tag bus and the local apply come from), register it with `DI.register(MyBus).as(ChangeBus)` and name it in `authz.bus.service`. |

`authzChangeTag`, `authzDecisionTag`, `readAuthzChangeTag` and `changeBusTags` are exported for code that tags cached values with decision tags or reads the bus itself. A value that depends on the decisions of domain `d` carries `authzDecisionTag(L, t)` for every `L` of `lineage(d)` and for `undefined` (written `authz:*:<t>`): a change of an ancestor domain, or one without a domain, concerns `d` too, and bumps only its own tags.

```ts
const domains = await DI.resolve(AuthzDomains);
const tags = [...domains.lineage('fs'), undefined].map((d) => authzDecisionTag(d, 'subject:user:alice'));
// authz:root:subject:user:alice, authz:fs:subject:user:alice, authz:*:subject:user:alice
await cache().set(key, value, { ttl: '5m', tags });
```

## Important behaviour

- **The publishing process hears a change once**, before the tag bus round trip.
- **A publish the tag bus refuses does not fail, and is not sent again.** The local subscribers heard the change and the local cache stores applied it; the failure is counted (`cache.error`, `op: 'publish'`) and logged. Other processes keep the old answer as long as "What a missed change costs" says.
- **A process re-syncs once when it starts listening.** Its domains subscribe at boot, before the bus listens on the tag bus; once it listens (at once, or after retries every 5 seconds when the cache could not start), its domains drop every cached decision and reload their models once: changes published meanwhile may have passed it by. This "everything changed" is marked `local`: it is not sent to other processes, and the webhook sink of `@spinajs/authz-http` does not forward it. A subscriber of your own that forwards changes out of the process should skip `change.local` too.
- **A tag bus that may have lost deliveries re-syncs the process the same way.** When the tag bus reports a gap (`TagBus.onGap`: `RedisTagBus` after a reconnect, and on its first subscription), every domain of the process drops its cached decisions and reloads its models once, with the same `local` "everything changed". `DbTagBus` and `InProcessTagBus` report no gaps. With `RedisTagBus` a process re-syncs up to twice at start (when this bus subscribes and when Redis confirms): one more model load per domain, while no decision is cached yet. Each later reconnect costs one model reload per domain and one "refetch everything" push to every session of this process (`AccessPushTransport`); when Redis fails over, every process does this at once.
- **The bus ends with its container**: `dispose()` runs on the `di.dispose` event of the container that resolved it, so `DI.dispose()` stops its retry and leaves the tag bus. A change published after that is not sent.
- **Other processes receive the tags, not the actor.** `at` is the time the change arrived, and changes of one delivery to one domain arrive as one change.
- **A change is delivered locally at once, also inside a transaction.** Every publisher of the framework publishes after its commit. Do the same in your own code: a process that hears a change before its commit reads the old state again and keeps it.
- **Choose one bus, in every process.** `QueueChangeBus` and `TagBusChangeBus` both carry changes between processes. Import one of the two packages, in every process that reads or changes authorization data, and name the bus in `authz.bus.service` in the configuration all processes share. With the key unset the last imported bus is used, so two processes with different imports end up on different buses and never hear each other, and a process without the import uses `InProcessChangeBus` and tells nobody. A misspelt key under `authz.bus` is not reported: it counts as unset.

## What a missed change costs

The bus shortens the time a revoked permission stays in force on the other processes; it does not bound it. A process misses a change when the tag bus refused the publish, when the publishing process stopped between its commit and the publish, or when the write published nothing: a tuple, assignment, rule or policy written straight to its store instead of through `AuthzAdmin`. What ends the old answer on that process:

| What changed | What ends the old answer | Default |
| --- | --- | --- |
| an RBAC role assignment | `authz.rbac.cache.assignmentsTtlSeconds`, then `authz.cache.ttlSeconds` | up to 60 s + 60 s |
| a role definition in a database role store | `authz.rbac.cache.rolesCheckSeconds`, checked when a request preloads (the HTTP principal middleware, `runAs`); a process that only calls `check` does not check | about 60 s |
| a ReBAC tuple | `authz.cache.ttlSeconds` | 60 s |
| an ABAC policy in a database store | the model's store check, `authz.abac.cache.policiesCheckSeconds` ([The ABAC model](../authz-abac/01-abac-model.md#important-behaviour)) | about 60 s; up to 120 s while the store refuses its reads, up to 150 s while its reads hang |

A value cached with `@spinajs/cache` under decision tags in a store other processes share is dropped only by a change that arrives: a reload the ABAC store check or the RBAC role check starts bumps no tag, so such a value keeps the old answer until its own lifetime ends.

## Related

- [Caching and change propagation](../authz/06-caching-and-change-propagation.md): what a domain does with a change.
- [`@spinajs/authz-queue`](../authz-queue/04-queue-change-bus.md): the change bus over a message broker.
- [`@spinajs/cache`](../cache/README.md): tags, versions and the tag bus.
- [Recipes](recipes/README.md): task-first guides to this package.
