# log-otlp recipes

Task-first guides to `@spinajs/log-otlp`: shipping logs with trace ids to an OpenTelemetry Collector, and to a hosted backend with an API key, a spill file and a flush on shutdown.

| Recipe | Use it when |
| --- | --- |
| [Ship logs to an OpenTelemetry Collector with trace ids](01-ship-logs-to-an-otel-collector.md) | Logs should reach a Collector as OTLP records that link to their traces |
| [Send logs to a hosted OTLP backend with an API key, a spill file and a shutdown flush](02-ship-logs-to-a-hosted-backend.md) | Logs go straight to a hosted backend that needs an auth header, and undelivered entries should land on disk |

For targets, rules, layouts and context in general, see the [log recipes](../../log/recipes/README.md).
