---
"@spinajs/telemetry-common": patch
---

`Metrics.defineMetrics()` no longer leaves a metric in the registry when prom-client refuses its label (`le` on a histogram, `quantile` on a summary).
