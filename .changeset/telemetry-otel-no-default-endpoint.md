---
"@spinajs/telemetry-otel": major
---

Breaking: `otel.endpoint` and `otel.metrics.endpoint` have no default any more. When a key is not set, the exporter takes the standard variable of its signal (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`), then `OTEL_EXPORTER_OTLP_ENDPOINT`, then `http://localhost:4318`. Until now both keys defaulted to `otel.highlight.io`, and the endpoint variables had no effect.

Migration: an application that sends its telemetry to highlight.io without naming it adds `otel: { endpoint: 'https://otel.highlight.io:4318/v1/traces' }` to its configuration, and for metrics `otel: { metrics: { endpoint: 'https://otel.highlight.io:4318/v1/metrics' } }`. An application that sets its endpoints changes nothing. An `OtelTracing` or `OtelPerfSink` subclass finds the type of `this.endpoint` to be `string | undefined`.
