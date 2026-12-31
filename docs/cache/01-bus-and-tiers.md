# Message bus and tiered stores

## The message bus

`invalidate(tags)` publishes the tags on the [message bus](../message-bus/README.md). Before the call returns, every
configured cache of this process has dropped them, and the transport has the message for the other processes. A message
opens a configured cache the process has not used yet, so its shared store hears it.

- **Which transport carries it:** [`messageBus.transport`](../message-bus/02-transports.md#configuration), or the only
  registered transport that leaves the process. Without one, other replicas keep their entries until they end. A wrong
  name stops the start of the application.
- **In a transaction of the transport**, as with `DbMessageTransport` of `@spinajs/cache-orm`, the caches drop the tags at
  once and again after the commit. A rollback takes the message back, but not the first drop: that costs a miss.
- **When the transport refuses the message**, `invalidate()` still resolves and this process has dropped the tags. A
  warning is logged and the metric `messageBus.publishFailed` counts it; other processes keep their entries until they end.
- **During the shutdown** an invalidation still works: a server resolved before the caches may finish a request after they
  were disposed. The connection of a shared store must be open then: resolve it, or the `Orm`, before the server.
- **After a gap** in the connection, and once when it opens, the caches drop what they hold in memory (`clearLocal`).

A message carries tags, never a key or a value. Tags are not scoped: a bump of `any:invoice` in one tenant bumps that tag
for every tenant, which costs misses and never shares a value.

## The tag bus

The caches also listen on the older `TagBus`. `@spinajs/authn-cache`, `@spinajs/authz-cache` and `@spinajs/tenancy-cache`
publish on it, and `@spinajs/cache-orm` does for writes. `invalidate()` does not use it.

| Bus | When it is the bus |
| --- | --- |
| `InProcessTagBus` | No other package ranks a bus higher. One process only. |
| `RedisTagBus` of `@spinajs/cache-redis` | `cache.bus` names it. A bump published while a process is disconnected is lost; after it reconnects, the process drops what its caches hold in memory. |
| A bus of another package | It is registered under `TagBus` and its package called `preferTagBus('<Class>', rank)` with a rank above 0. |
| Any registered bus | `cache.bus` names it. A name nobody registered fails the first cache call with `InvalidOption`. |

## Tiered store

```json
{ "cache": { "caches": { "shared": { "store": "TieredCacheStore", "lower": "RedisCacheStore", "consistency": "eventual" } } } }
```

A `MemoryCacheStore` (`upper`, the default and the only store allowed there) in front of a shared store (`lower`).

| Consistency | A read | Stale for at most |
| --- | --- | --- |
| `eventual` (default) | the upper tier until the `ttl` of its entry ends; after that, or on a miss there, the lower tier, whose entry is copied up with its own lifetime. A stale entry (`swr`) of the upper tier is the answer only when the lower tier has no entry or does not answer | none in the process that invalidated; elsewhere the bus delay, with a lost message until the entry ends |
| `strict` | the lower tier, every time, also while it is down (a miss) | nothing the lower tier does not show |

The `consistency` option of a read overrides the cache's setting for one call. A copy ends when the entry it copied
ends; an entry read while a bump reached the upper tier is served and not copied. A write goes to the upper tier, then
to the lower one, each under the versions read before the value was computed, so a bump in between leaves both invalid.
With `swr`, when the lower tier refused a write but still holds the entry before it, that older entry can be the answer
once the `ttl` of the newer one has ended. A read inside the `swr` window waits for the lower tier like a miss does.

When the lower tier fails, what only it holds is a miss and new entries stay in the upper tier. After
`cache.breaker.failures` failures in a row (default 5, at least 1) it is not called for `cache.breaker.resetAfter`
(default `'10s'`, above 0), then one call per such period tries it until one succeeds. A wrong value fails the boot and
names the key.

Bumps are always sent to it, open breaker or not. A bump it refuses is kept, and the lower tier is not read or written
by this process until every kept bump was sent (the next call sends them first, and a second refusal then counts as one
of the failures): meanwhile `strict` reads are misses, `eventual` reads answer from the
upper tier (which took the bump), and new entries stay in the upper tier. A cache whose store is a shared store itself
is treated the same way. At most 10,000 tags are kept per store; past that the store is not used for `cache.maxTtl`
after the last bump that could not be kept, the time after which every entry built before it is gone. The kept bumps
live in the process: one that stops before the store answers again loses them, and then `cache.maxTtl` after the write
is the bound for what it invalidated (every other process that heard the invalidation keeps its own copy). A process
sends its kept bumps before its own next use of the store, or with its next bump, not at once: a process that did not
hear the invalidation (one started or restarted since) may read an entry from before it as valid until then, at most
`cache.maxTtl` after the write. While a bump is on its way and not refused yet, reads still use the store.
