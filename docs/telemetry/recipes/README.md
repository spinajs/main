# telemetry recipes

Task-first guides to `@spinajs/telemetry`: Prometheus scraping, your own metrics, perf timing, readiness probes, request statistics and access to the endpoints.

| Recipe | Use it when |
| --- | --- |
| [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md) | A service should show up in Prometheus with request metrics, behind a scrape token |
| [Publish your own business metrics](02-publish-business-metrics.md) | Orders, signups or queue lengths belong on the same `/metrics` as the technical series |
| [Time code paths with Perf](03-time-code-paths.md) | You need to know which step of a slow request is slow, or count cache misses |
| [Add readiness checks for your dependencies](04-add-readiness-checks.md) | Kubernetes or a load balancer should take a replica out when its database or broker fails |
| [Track latency, errors and Apdex per route](05-track-latency-and-apdex.md) | You have a latency target, or need the slowest and most failing routes |
| [Control who reads telemetry](06-control-access.md) | Staff roles, network-only probes, or your own ops routes guarded like the telemetry endpoints |

Trace export over OpenTelemetry is not part of this package: see [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md). Libraries that only publish metrics depend on [`@spinajs/telemetry-common`](../../telemetry-common/README.md).
