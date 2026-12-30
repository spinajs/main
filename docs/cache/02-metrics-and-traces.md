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
| `cache.error` | counter | `cache`, `layer`, `op` | a store call failed (`op`: `get`, `set`, `delete`, `versions`, `bump`, `decode`, `refresh`, `open`) |
| `messageBus.publishFailed` | counter | none | the transport refused a message, for example of `invalidate(tags)`. `@spinajs/message-bus` counts it |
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
