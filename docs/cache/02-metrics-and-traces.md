# Metrics and traces

Every cache counts through `Perf`, so the numbers reach every registered `PerfSink`: the log, Prometheus
(`@spinajs/telemetry`) and OpenTelemetry (`OtelPerfSink` of `@spinajs/telemetry-otel`).

| Metric | Kind | Labels | When |
| --- | --- | --- | --- |
| `cache.hit` | counter | `cache`, `layer` | a fresh value was served |
| `cache.stale` | counter | `cache`, `layer` | a stale value was answered by `wrap` or `lookup` |
| `cache.miss` | counter | `cache`, `layer` | nothing usable was found |
| `cache.store` | counter | `cache`, `layer` | an entry was written |
| `cache.skip` | counter | `cache`, `layer`, [`reason`](#reasons-of-a-skip) | the cache or its store was not used |
| `cache.invalidate` | counter, by tags | `cache`, `layer` | `invalidate(tags)` |
| `cache.error` | counter | `cache`, `layer`, [`op`](#operations-of-an-error) | something failed and was read as a miss, or an invalidation did not reach the store |
| `messageBus.publishFailed` | counter | none | the transport refused a message, for example of `invalidate(tags)`. `@spinajs/message-bus` counts it |
| `cache.orm.tagLog.gapExpired` | counter, by gaps | `connection` | the tail of `@spinajs/cache-orm` gave up a sequence that [did not commit in time](../cache-orm/03-tag-log.md#late-commits) |
| `cache.compute` | span (ms) | `cache`, `layer` | the computation of `wrap`, also one that failed. Not measured when a scope turned caching off |

`layer` is `app` unless the caller passes `layer: 'orm'` or `'http'`; any other value is counted as `app`. A cache name
the configuration does not list is counted as `unconfigured`. No key, tag or tenant is ever a label. A tiered store
counts its lower tier's failures and skips with `cache`, `tier: 'lower'` and `op` or `reason`.

### Reasons of a skip

| `reason` | Why |
| --- | --- |
| `scope` | a `CacheScope` answered `null`, so the call caches nothing |
| `breaker` | the store failed too often and is [skipped for a while](01-bus-and-tiers.md#the-breaker) |
| `refused` | the store refused an invalidation that is [not sent yet](01-bus-and-tiers.md#an-invalidation-the-store-refused) |

[`@spinajs/cache-http`](../cache-http/01-tags-and-validators.md#tags-from-the-orm) and
[`@spinajs/cache-orm`](#the-query-cache-of-the-orm) add reasons of their own.

### Operations of an error

| `op` | What failed |
| --- | --- |
| `get`, `set`, `delete`, `versions` | the call of the store |
| `bump` | an invalidation in the store. It is kept and sent again |
| `open` | opening the store, for example its connection |
| `decode` | reading the bytes of an entry back. The entry is deleted |
| `refresh` | the `compute()` of a background refresh. The stale value stays until its window ends |

[`@spinajs/cache-orm`](#the-query-cache-of-the-orm) adds operations of its own.

## Traces

Every read marks the active OpenTelemetry span, when there is one, with `spina.cache.hit`, `spina.cache.name` and
`spina.cache.tags` (`SpinaAttr.CacheHit`, `CacheName`, `CacheTags`), the first 32 tags of the call; `get`
names none. The package uses the OpenTelemetry API only; it loads no SDK.

## The query cache of the ORM

`@spinajs/cache-orm` counts under the same names with `layer: 'orm'`. Its `cache.error` has these
values of `op` too, which carry no `cache` label:

| `op` | What failed | Effect |
| --- | --- | --- |
| `capture` | deciding whether a bulk write can be captured | the write drops every entry of its table |
| `poll` | reading the tag log | the next poll reads it again |
| `publish` | working out the tags of a write | the write drops every entry of its table |
| `publish` | finding the transport for the tags of a write, or sending them | the entries it should drop stay until they end |
| `port` | another package replaced the result cache of the ORM; counted for each select that wants the cache | every statement runs without a cache |

Its `cache.skip` has four values of `reason` too: `transaction` for a statement with its own `.cache()`
[inside a transaction](../cache-orm/01-reads.md#transactions), and `opaque`, `untracked` and `principal` for a select
[that may not be cached](../cache-orm/01-reads.md#what-is-refused).
