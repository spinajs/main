# telemetry-otel recipes

Task-first guides to `@spinajs/telemetry-otel`: OTLP export of traces and metrics, spans for flows that outlive one handler, and authorization decisions you can find from a trace.

| Recipe | Use it when |
| --- | --- |
| [Export traces and metrics to an OpenTelemetry Collector](01-export-to-a-collector.md) | Spans and `Perf` metrics should reach a collector or a hosted OTLP backend |
| [Trace a flow that spans several handlers](02-trace-a-flow-across-handlers.md) | One business flow (an upload session, a payment) starts in one handler and ends in another, minutes later |
| [Link authorization decisions to traces](03-link-authorization-decisions-to-traces.md) | You need to get from a 403 to its trace, or ship decision records next to your spans |

Spans around your own code, sampling, console export and span assertions belong to `@spinajs/tracing`: see the [tracing recipes](../../tracing/recipes/README.md). Prometheus scraping and readiness checks are in the [telemetry recipes](../../telemetry/recipes/README.md).
