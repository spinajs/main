# `@spinajs/telemetry-common`

Prometheus metrics for apps and libraries: one shared `Metrics` service with its own registry, on which you declare counters, gauges, histograms and summaries. It depends on `@spinajs/di` and `prom-client` only, so a library can publish metrics without the HTTP stack.

## Install

```sh
npm install @spinajs/telemetry-common
```

Importing the package registers `Metrics` in the root DI container (`@Injectable()` runs at import time). Nothing else needs wiring.

## Features

| Feature | What it does |
| --- | --- |
| [Metrics service](01-metrics-service.md) | Get the shared service, render its metrics as Prometheus text, add process metrics |
| [Metric definitions](02-metric-definitions.md) | Declare counters, gauges, histograms and summaries for an app or a library |
| [Custom metrics service](03-custom-metrics-service.md) | Write a subclass that adds default labels, checks metric names or changes the output |
| [Registry access](04-registry-access.md) | Use prom-client directly: values read at scrape time, default labels, JSON output |
| [Recipes](recipes/README.md) | Step-by-step guides: a library's own metrics, a scrape server, a Pushgateway push |

## Quick start

Count invoices by outcome and print the Prometheus text.

```ts sample
import { DI } from '@spinajs/di';
import { Metrics, Counter } from '@spinajs/telemetry-common';

const metrics = DI.resolve(Metrics);

const billing = metrics.defineMetrics('billing', [
  { name: 'invoices_total', help: 'Invoices issued, by outcome', type: 'counter', labelNames: ['outcome'] },
]);

const invoices = billing['invoices_total'] as Counter<string>;
invoices.inc({ outcome: 'paid' });

metrics.render().then((text) => console.log(text));
// # HELP billing_invoices_total Invoices issued, by outcome
// # TYPE billing_invoices_total counter
// billing_invoices_total{outcome="paid"} 1
```

## Not in this package

It does not serve an endpoint. `GET /metrics`, the HTTP request metrics, the `Perf` metrics and the `telemetry.*` configuration are in [`@spinajs/telemetry`](../telemetry/README.md), which renders the same `Metrics` service and re-exports everything from this package.

## Extension points at a glance

| Extension point | How you plug in | Page |
| --- | --- | --- |
| `Metrics` service | `DI.register(MyMetrics).as(Metrics)` before the first resolve | [Custom metrics service](03-custom-metrics-service.md#metrics-custom-implementation) |
| `Metrics` methods | Subclass, override `defineMetrics()`, `render()`, `contentType()` or `collectDefault()` | [Custom metrics service](03-custom-metrics-service.md#extending-instead-of-replacing) |
| Your package's metric set | `defineMetrics(prefix, defs)` | [Metric definitions](02-metric-definitions.md#publish-metrics-from-a-library) |
| prom-client registry | `getRegistry()`, then any prom-client API | [Registry access](04-registry-access.md#examples) |

## Who writes into `Metrics`

| Package | Prefix | Metrics |
| --- | --- | --- |
| `@spinajs/telemetry` | `http` (`telemetry.prefix`) | `http_requests_total`, `http_request_duration_ms`, `http_requests_in_flight` |
| `@spinajs/telemetry` | `perf` | `perf_span_duration_ms`, `perf_events_total`, `perf_scope_total_ms` |
| `@spinajs/telemetry` | none (prom-client) | `process_*`, `nodejs_*` through `collectDefault()`, when `telemetry.collectDefaultMetrics` is `true` |
| `@spinajs/orm` | `orm` | Pool gauges, acquire histogram, connection state; see [ORM observability](../orm/13-observability-and-resilience.md) |
| `@spinajs/http-socket` | `socket` | Commands, durations, connections, streams; see [Socket observability](../http-socket/16-observability.md) |
| `@spinajs/scheduler` | `scheduler` | `scheduler_runs_total`, `scheduler_run_duration_seconds`, `scheduler_step_duration_seconds`, `scheduler_lag_seconds`, `scheduler_retries_total`, `scheduler_consecutive_failures` |

Pick a prefix no other package uses: `defineMetrics()` throws when the full name is taken by a metric with another definition.

## Related packages

- [`@spinajs/telemetry`](../telemetry/README.md): serves `GET /metrics` from this singleton, defines the HTTP and perf metrics, calls `collectDefault()` at boot.
- [`@spinajs/di`](../di/README.md): `Metrics` is a DI singleton; see [lifetimes](../di/04-lifetimes.md) and [registering services](../di/01-registering-services.md#replacing-a-registered-service).
- [`@spinajs/orm`](../orm/13-observability-and-resilience.md) and [`@spinajs/http-socket`](../http-socket/16-observability.md): libraries that publish their metrics through this package.
- [`@spinajs/log-common`](../log-common/09-perf-instrumentation.md): the `Perf` facade, whose `PromMetricSink` in `@spinajs/telemetry` writes into `Metrics`.
- [prom-client](https://github.com/siimon/prom-client) 14: the metric implementation underneath.
