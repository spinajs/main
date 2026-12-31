---
'@spinajs/telemetry-otel': minor
---

`OtelTracing` logs a trace collector that is down. The first failed export writes one `warn` on the `otel` logger, `otel export to <endpoint> failed (<reason>); further failures are not logged until an export succeeds`, as the metrics export does. The next outage after a successful export is logged again. When the first failure is the export at shutdown, this line comes before `otel export: the spans still buffered at shutdown were not exported (<reason>)`.

The line about the metrics of the last interval that `OtelPerfSink` writes at shutdown holds the redacted `reason` in place of the `error` object.
