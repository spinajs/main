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

## Tiered store

```json
{ "cache": { "caches": { "shared": { "store": "TieredCacheStore", "lower": "RedisCacheStore", "consistency": "eventual" } } } }
```

A `MemoryCacheStore` (`upper`) in front of a shared store (`lower`). `maxEntries` and `maxBytes` of the cache bound the
upper tier. Import the package of the lower store, here `@spinajs/cache-redis`.

| Consistency | A read asks | Stale for at most |
| --- | --- | --- |
| `eventual` (default) | The upper tier until the `ttl` of its entry ends. After that, or on a miss there, the lower tier | Nothing in the process that invalidated. Elsewhere the delay of the message; after a lost message, until the entry ends |
| `strict` | The lower tier, every time. While it is down, every read is a miss | Nothing the lower tier does not show |

The `consistency` option of a read overrides the cache's setting for one call.

- **A read of the lower tier copies the entry up** with its own lifetime, so the copy ends when the entry ends. An entry
  read while a bump, a `delete` or a `set` reached the upper tier is served and not copied.
- **A write goes to the upper tier, then to the lower one,** each under the versions read before the value was computed.
  A bump in between leaves both invalid.
- **With `swr`, a read inside the window waits for the lower tier,** like a miss does: another process may have refreshed
  the entry. The stale entry of the upper tier is the answer only when the lower tier has no entry or does not answer.
- **An older entry can come back with `swr`.** This happens when the lower tier refused a write and still holds the entry
  before it: that one can be the answer once the `ttl` of the newer one has ended.

## When a store fails

These rules hold for the store of every cache, and for the lower tier of a tiered one.

### The breaker

After `cache.breaker.failures` failures in a row (default 5, at least 1) the store is not called for
`cache.breaker.resetAfter` (default `'10s'`, above 0). Then one call per such period tries it, until one succeeds. A wrong
value of these keys fails the boot and names the key.

| Cache | While its store, or its lower tier, fails or is skipped |
| --- | --- |
| On a shared store | Every read is a miss, and nothing is stored |
| Tiered, `eventual` | The upper tier answers what it holds, and new entries stay in it |
| Tiered, `strict` | Every read is a miss |

### An invalidation the store refused

An invalidation is always sent to the store, open breaker or not. When the store refuses it:

1. The process keeps its tags in memory. It does not read or write the store until every kept tag was sent. The table
   above holds meanwhile; the upper tier of a tiered store took the invalidation, so it answers no old value.
2. The next call that the breaker lets through, or the next invalidation, sends the kept tags first. When the store
   refuses them again before a call, that counts as one of the failures of the breaker.

A bump that comes while the store cannot be opened is kept and sent in the same way.

- **Reads still use the store while an invalidation is on its way** and not refused yet.
- **At most 10,000 tags are kept per store.** Past that the store is not used for `cache.maxTtl` after the last bump that
  could not be kept. By then every entry built before it is gone.
- **A process that stops before the store answers again loses its kept tags.** What they should have dropped can be read
  until `cache.maxTtl` after the write, by every process that did not hear the invalidation itself.
- **Another process can read an old entry until the kept tags are sent.** They are sent with the next use of the store, not
  at once. This concerns a process that did not hear the invalidation, such as one started since. The bound is again
  `cache.maxTtl` after the write.

## Related

- [Transports](../message-bus/02-transports.md): which one to install and how to name it.
- [Metrics and traces](02-metrics-and-traces.md): the counters of failures and skips.
- [Keep hot values in memory in front of Redis](../cache-redis/recipes/03-memory-tier-in-front-of-redis.md): a complete sample.
