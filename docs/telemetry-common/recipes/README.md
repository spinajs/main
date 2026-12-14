# telemetry-common recipes

Task-first guides to `@spinajs/telemetry-common`: metrics in packages and processes that run without `@spinajs/telemetry` and the HTTP stack.

| Recipe | Use it when |
| --- | --- |
| [Publish metrics from a library without the HTTP stack](01-instrument-a-library.md) | A reusable package or a domain module should own a tested metric set and depend on `@spinajs/di` and `@spinajs/telemetry-common` only |
| [Expose metrics from a worker or a batch job](02-expose-metrics-without-http.md) | A queue worker needs its own scrape endpoint, or a cron job must push its results to a Pushgateway |

Business metrics, scrape tokens, perf timing and readiness checks in an HTTP app are in the [telemetry recipes](../../telemetry/recipes/README.md).
