# Metrics and traces

Every cache counts through `Perf`, so the numbers reach every registered `PerfSink`: the log, Prometheus
(`@spinajs/telemetry`) and OpenTelemetry (`OtelPerfSink` of `@spinajs/telemetry-otel`).

| Metric | Kind | Labels | When |
| --- | --- | --- | --- |
| `cache.hit` | counter | `cache`, `layer` | a fresh value was served |
| `cache.stale` | counter | `cache`, `layer` | a stale value was served while a refresh runs |
| `cache.miss` | counter | `cache`, `layer` | nothing usable was found |
| `cache.store` | counter | `cache`, `layer` | an entry was written |
| `cache.skip` | counter | `cache`, `layer`, `reason` (`scope`, `breaker`, `refused`) | caching was off for the call, the store is skipped after failures, or it refused bumps that are not sent yet |
| `cache.invalidate` | counter, by tags | `cache`, `layer` | `invalidate(tags)` |
| `cache.error` | counter | `cache`, `layer`, `op` | a store call failed (`op`: `get`, `set`, `delete`, `versions`, `bump`, `decode`, `refresh`, `open`); `@spinajs/cache-orm` adds [its own](#the-query-cache-of-the-orm) |
| `messageBus.publishFailed` | counter | none | the transport refused a message, for example of `invalidate(tags)`. `@spinajs/message-bus` counts it |
| `messageBus.unreadable` | counter | none | `@spinajs/cache-redis` dropped a message it cannot read |
| `cache.orm.tagLog.gapExpired` | counter, by gaps | `connection` | the tail of `@spinajs/cache-orm` gave up a sequence that [did not commit in time](../cache-orm/03-tag-log.md#late-commits) |
| `cache.compute` | span (ms) | `cache`, `layer` | the computation of `wrap` |

`layer` is `app` unless the caller passes `layer: 'orm'` or `'http'`; any other value is counted as `app`. A cache name
the configuration does not list is counted as `unconfigured`. No key, tag or tenant is ever a label. A tiered store
counts its lower tier's failures and skips with `cache`, `tier: 'lower'` and `op` or `reason`.

Every read marks the active OpenTelemetry span, when there is one, with `spina.cache.hit`, `spina.cache.name` and
`spina.cache.tags` (`SpinaAttr.CacheHit`, `CacheName`, `CacheTags`). The package uses the OpenTelemetry API only; it
loads no SDK.

After `cache.breaker.failures` failures in a row (default 5) a cache's store is not called for
`cache.breaker.resetAfter` (default `10s`); then one call per such period is tried until one succeeds. Bumps are sent to the
store whatever its breaker says.

## The query cache of the ORM

`@spinajs/cache-orm` counts under the same names with `layer: 'orm'`. Its `cache.error` has these values of `op` too:

| `op` | What failed | Effect |
| --- | --- | --- |
| `capture` | deciding whether a bulk write can be captured | the write drops every entry of its table |
| `poll` | reading the tag log | the next poll reads it again |
| `publish` | working out the tags of a write | the write drops every entry of its table |
| `publish` | finding the transport for the tags of a write | the entries it should drop stay until they end |
| `port` | another package replaced the result cache of the ORM; counted for each select that wants the cache | every statement runs without a cache |

Its `cache.skip` counts selects that `.cache()` covers and that run without the cache, with these values of `reason`:

| `reason` | Why |
| --- | --- |
| `transaction` | the select runs inside a transaction |
| `opaque` | what it reads cannot be described: a populate select, or a statement with `cache.orm.onOpaque: 'skip'` |
| `untracked` | a populate select reads a table that no cacheable model maps |
| `principal` | a populate select is filtered for the current user |
