---
"@spinajs/telemetry-common": major
"@spinajs/orm": patch
"@spinajs/http-socket": patch
"@spinajs/scheduler": patch
"@spinajs/telemetry": patch
---

`Metrics.defineMetrics()` called again with the same definitions returns the existing metrics with their values; before, it replaced them and every counter started again at 0. A name that is taken by a metric of another type, or with other labels, buckets or percentiles, or by a metric registered directly on the registry, now throws instead of being replaced. `@spinajs/orm`, `@spinajs/http-socket` and `@spinajs/scheduler` catch that error: when an application took one of their metric names, all metrics of that package are missing without a message. Migration: to set values to zero, call `metrics.getRegistry().resetMetrics()`. A `Metrics` replacement with its own `defineMetrics()` must also accept repeated calls: the packages call it each time they record.
