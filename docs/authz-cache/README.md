# `@spinajs/authz-cache`

Carries authorization changes between processes on the [message bus](../message-bus/README.md). A role, grant or policy changed on one process drops the cached decisions of every process the message bus reaches. With `@spinajs/cache-orm` installed the messages go through the application's own database, so no message broker and no Redis are needed.

The decision cache does not move: each process keeps its own ([Caching and change propagation](../authz/06-caching-and-change-propagation.md)). This package changes only how a change reaches the other processes. Without it, or another bus that crosses processes, they keep the old answer until their own caches expire: see [What a missed change costs](#what-a-missed-change-costs).

## Install

```sh
npm install @spinajs/authz-cache
```

Import it once in the entry of every process, before the authz domains boot, together with the package of a [message transport](#message-transport), and name the bus:

```ts
import '@spinajs/cache-orm'; // or '@spinajs/cache-redis'
import '@spinajs/authz-cache';
```

```ts
export default {
  authz: { bus: { service: 'MessageBusChangeBus' } },
};
```

## How it works

Publishing, on the process that made the change:

1. `AuthzAdmin` publishes an `AuthzChange` (`domain?`, `tags`, `actor?`, `at`) after its commit; `@spinajs/authz-orm` does the same after a committed delete, move, soft delete, archive or rebuild of an `@AccessResource` row.
2. `MessageBusChangeBus.publish(change)` hands it to this process's subscribers at once.
3. It writes the change as message bus tags: each tag of the change as `authz:<domain>:change:<tag>`, and each decision tag that `invalidationTags` of `@spinajs/authz` maps them to as `authz:<domain>:<tag>`. A change without a domain, or with one that is not a domain name, uses `*` as its domain. A change with more than 1000 tags, or with a tag longer than 256 characters, travels as the single tag `*`.
4. It publishes the tags on the `MessageBus` of its container. The caches of `@spinajs/cache` on this process drop the values that carry them, and the transport sends them to the other processes.

Receiving, on every process:

5. The message bus delivers the tags. `MessageBusChangeBus` skips a message it published itself: its subscribers heard the change already.
6. The change tags of one message are grouped by domain. Each group becomes one `AuthzChange` with the tags as they were published, `at` set to the time it arrived and no `actor`.
7. Every authz domain the change concerns invalidates its decision caches and passes the tags to its models, as for a change made on this process.
8. The caches drop every tag of the message, decision tags included, so a value cached with `@spinajs/cache` under the decision tags of the domain is dropped too. A change of a domain also concerns its child domains, and a change without a domain concerns every domain, but it sends only its own `authz:<domain>:` (or `authz:*:`) tags. So a value that depends on the decisions of domain `d` must carry the decision tag for every domain of `AuthzDomains.lineage(d)` and for `*`, as shown under "Services and extension points".

```mermaid
sequenceDiagram
  participant Admin as AuthzAdmin (process A)
  participant BusA as MessageBusChangeBus (A)
  participant Tags as MessageBus
  participant BusB as MessageBusChangeBus (B)
  participant Domain as authz domain (B)
  Admin->>BusA: publish(change) after commit
  BusA->>BusA: deliver to A's subscribers
  BusA->>Tags: authz:<d>:change:<tag>, authz:<d>:<decision tag>
  Tags->>BusA: its own message, skipped
  Tags->>BusB: the tags
  BusB->>Domain: AuthzChange { domain, tags, at }
```

### Message transport

The transport of the message bus decides which processes a change reaches:

| Installed | Transport | A change reaches |
| --- | --- | --- |
| no transport package | `InProcessTransport` | this process only |
| `@spinajs/cache-orm`, migrated | [`DbMessageTransport`](../cache-orm/03-tag-log.md#messages-of-the-message-bus) | every process on the same database, within `cache.orm.tagLog.pollMs` |
| `@spinajs/cache-redis` | [`RedisMessageTransport`](../cache-redis/02-message-transport.md) | every process on the same Redis and `keyPrefix`, within milliseconds |
| your own | the class you register | what it reaches ([Transports](../message-bus/02-transports.md)) |

With one transport package there is nothing to configure. With two, name one in `messageBus.transport`: [the application does not start](../message-bus/02-transports.md#configuration) without the name, or with a name that is not registered. An application without a transport package starts, and its changes stay in the process.

## Cached access lists

The package registers `MessageBusCacheTags`, the `AuthzCacheTags` of `@spinajs/authz`: it renders the tags of an access plan
as decision tags under the plan's domain, each of its ancestors and `*`, the domains whose changes reach it. Every change
`MessageBusChangeBus` publishes that could change the plan sends one of them. `@spinajs/authz-orm` puts the rendered tags into
the record an `.accessible()` statement leaves for a result cache
([what a filtered statement records](../authz-orm/01-access-lists.md#what-a-filtered-statement-records)).

```ts
const query = Task.query().accessible('task:read');
await query;
query.Context.principalReads?.authz;   // { kind: 'read', tags: ['authz:root:*', 'authz:*:*', 'authz:root:subject:user:alice', …], … }
```

It renders nothing unless the list's domain and every ancestor of it booted with `MessageBusChangeBus` (`authz.bus.service`);
the record is then `uncached`, naming the reason, which a result cache asked to keep the rows reports.

## With `@spinajs/cache-orm`

The messages go through the table `cache_tag_log` once `@spinajs/cache-orm` is imported and its migration has run ([the tag log](../cache-orm/03-tag-log.md#messages-of-the-message-bus)):

- `publish` appends one row per tag on `cache.orm.tagLog.connection`. Outside a transaction the rows commit at once, and the change reaches every other process on its next poll (`cache.orm.tagLog.pollMs`, default one second).
- Inside a transaction on that connection, the rows commit or roll back with it: other processes hear a change only once it has committed. The process that published hears it at once. Its cached decisions are dropped at that moment only, its `@spinajs/cache` values then and again after the commit. If the transaction stays open longer than `cache.orm.tagLog.lagWindowMs` (30 seconds) after the publish, the other processes' readers may pass it over.
- A process that starts listening hears every change committed after its subscription: its first read of the log reaches back `lagWindowMs`. Keep `lagWindowMs` well above `pollMs` plus the clock skew between hosts: rows carry the writer's clock and the cut-off is the reader's. The defaults, 30 s against 1 s, leave that room. Changes from before the subscription are covered by the local re-sync (see "Important behaviour").
- The change is durable once its rows are committed. The other processes do not learn of it if the process stops between the admin's commit and the append, or if the append fails. A failed append is a refused publish (see "Important behaviour"). See also "What a missed change costs".
- Without the `cache_tag_log` table (the migration has not run), nothing is appended and a change stays on the process that made it. `@spinajs/cache-orm` warns once per connection.

```ts
// two processes, one database: process B drops alice's decisions on its next poll
await admin.assign(actor, { subject: { type: 'user', id: 'alice' }, role: 'editor', scope: { type: 'project', id: '7' } });
```

## Configuration

The package has no key of its own.

| Key | Owner | Meaning here |
| --- | --- | --- |
| `authz.bus.service` | `@spinajs/authz` | `'MessageBusChangeBus'` selects this bus. Unset, the last registered `ChangeBus` is used: this one when the package was imported last. |
| `messageBus.transport` | [`@spinajs/message-bus`](../message-bus/02-transports.md#configuration) | The transport that carries the changes. Needed only with more than one transport package. |
| `authz.cache.ttlSeconds` | `@spinajs/authz` | How long a cached decision lives. A process that missed a change keeps the old answer at least that long: see "What a missed change costs". |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Change bus | `ChangeBus`, singleton, picked by `authz.bus.service` | `MessageBusChangeBus` once named or imported last | `InProcessChangeBus` (`@spinajs/authz`), `QueueChangeBus` (`@spinajs/authz-queue`) | To change how a change travels, write a [`MessageTransport`](../message-bus/02-transports.md). To change what is sent or heard, subclass `MessageBusChangeBus`, register it with `DI.register(MyBus).as(ChangeBus)` and name it in `authz.bus.service`. |

`authzChangeTag`, `authzDecisionTag`, `readAuthzChangeTag` and `changeBusTags` are exported for code that tags cached values with decision tags or listens on the message bus itself. A value that depends on the decisions of domain `d` carries `authzDecisionTag(L, t)` for every `L` of `lineage(d)` and for `undefined` (written `authz:*:<t>`): a change of an ancestor domain, or one without a domain, concerns `d` too, and sends only its own tags.

```ts
const domains = await DI.resolve(AuthzDomains);
const tags = [...domains.lineage('fs'), undefined].map((d) => authzDecisionTag(d, 'subject:user:alice'));
// authz:root:subject:user:alice, authz:fs:subject:user:alice, authz:*:subject:user:alice
await cache().set(key, value, { ttl: '5m', tags });
```

## Important behaviour

- **The subscribers of the publishing process hear a change once**, before the message leaves, also inside a transaction.
- **A publish the transport refuses does not fail, and is not sent again.** The local subscribers heard the change and the local caches dropped its tags. The failure is counted as `messageBus.publishFailed` and logged. Other processes keep the old answer as long as "What a missed change costs" says.
- **A process re-syncs once when it starts listening.** Its domains subscribe at boot, before the message bus listens to the other processes. Once it listens, at once or [after retries](../message-bus/01-publish-and-listen.md#gaps), its domains drop every cached decision and reload their models once: changes published meanwhile may have passed it by. This "everything changed" is marked `local`: it is not sent to other processes, and the webhook sink of `@spinajs/authz-http` does not forward it. A subscriber of your own that forwards changes out of the process should skip `change.local` too.
- **A gap re-syncs the process the same way.** When the transport may have lost messages, for example when Redis was not reachable, the message bus reports a [gap](../message-bus/01-publish-and-listen.md#gaps). Every domain of the process then drops its cached decisions and reloads its models once, with the same `local` "everything changed". `DbMessageTransport` reports no gaps. A gap costs one model reload per domain and one "refetch everything" push to every session of this process (`AccessPushTransport`); when Redis fails over, every process does this at once.
- **The bus ends with its container.** A change made during the shutdown, for example by a request the server still finishes, is sent as long as the connection of the transport is open: see [The end of the application](../message-bus/01-publish-and-listen.md#the-end-of-the-application). A change published after the message bus ended is not sent and is logged, and a new subscriber then hears only this process.
- **Other processes receive the tags, not the actor.** `at` is the time the change arrived, and the tags of one message for one domain arrive as one change.
- **A change is delivered locally at once, also inside a transaction.** Every publisher of the framework publishes after its commit. Do the same in your own code: a process that hears a change before its commit reads the old state again and keeps it. Inside a transaction on the connection of `DbMessageTransport`, a message that cannot be written also costs that transaction on PostgreSQL: the publish does not fail, the commit does ([why](../message-bus/02-transports.md#important-behaviour)).
- **Choose one bus, in every process.** `QueueChangeBus` and `MessageBusChangeBus` both carry changes between processes. Import one of the two packages, in every process that reads or changes authorization data, and name the bus in `authz.bus.service` in the configuration all processes share. With the key set, a process that misses the import does not boot its authz domains: `AuthzConfigError` names the missing class. With the key unset the last imported bus is used. Two processes with different imports then end up on different buses and never hear each other, and a process without an import uses `InProcessChangeBus` and tells nobody. A misspelt key under `authz.bus` is not reported: it counts as unset.

## What a missed change costs

The bus shortens the time a revoked permission stays in force on the other processes; it does not bound it. A process misses a change when the transport refused the publish, when the publishing process stopped between its commit and the publish, or when the write published nothing: a tuple, assignment, rule or policy written straight to its store instead of through `AuthzAdmin`. It also misses a change that was published inside a transaction on `cache.orm.tagLog.connection` when that transaction rolled back but the change itself is stored outside it, for example because `db.Aliases.authz` names another connection: the message is gone, and nothing is logged ([why](../message-bus/02-transports.md#important-behaviour)). Keep both on one connection, or do not change authorization data inside a transaction on the other one. What ends the old answer on that process:

| What changed | What ends the old answer | Default |
| --- | --- | --- |
| an RBAC role assignment | `authz.rbac.cache.assignmentsTtlSeconds`, then `authz.cache.ttlSeconds` | up to 60 s + 60 s |
| a role definition in a database role store | `authz.rbac.cache.rolesCheckSeconds`, checked when a request preloads (the HTTP principal middleware, `runAs`); a process that only calls `check` does not check | about 60 s |
| a ReBAC tuple | `authz.cache.ttlSeconds` | 60 s |
| an ABAC policy in a database store | the model's store check, `authz.abac.cache.policiesCheckSeconds` ([The ABAC model](../authz-abac/01-abac-model.md#important-behaviour)) | about 60 s; up to 120 s while the store refuses its reads, up to 150 s while its reads hang |

A value cached with `@spinajs/cache` under decision tags in a store other processes share is dropped only by a change that arrives: a reload the ABAC store check or the RBAC role check starts sends no tag, so such a value keeps the old answer until its own lifetime ends.

## Related packages

- [Caching and change propagation](../authz/06-caching-and-change-propagation.md): what a domain does with a change.
- [`@spinajs/authz-queue`](../authz-queue/04-queue-change-bus.md): the change bus over a message broker.
- [`@spinajs/message-bus`](../message-bus/README.md): transports, gaps and retries.
- [`@spinajs/cache`](../cache/README.md): tags and versions.
- [Recipes](recipes/README.md): task-first guides to this package.
