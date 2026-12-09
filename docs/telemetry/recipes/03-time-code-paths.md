# Time code paths with Perf

Mark a service method with `@Measure()`, wrap a block in `Perf.measure()`, count events with `Perf.count()`. With `@spinajs/telemetry` loaded, each measurement becomes a `perf_*` Prometheus series and a row in the JSON view `GET /telemetry/perf`, with no metric definitions of your own.

## When to use

- You want to know which step of a slow endpoint is slow: template rendering, an external API, a query.
- Cache hits and misses, retries or fallbacks should be counted.
- You need the database time per HTTP request, not per query.

## What you need

- Packages: `@spinajs/telemetry`, `@spinajs/log` (the `Perf` facade and `@Measure()`).
- The package barrel imported, so `TelemetryBootstrapper` connects the perf sinks; see [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md).

## Steps

1. Put `@Measure()` on the methods to time. Without a name it uses `ClassName.method`; a fixed name keeps the series stable across refactors.
2. Time inner steps with `Perf.measure(name, fn)`. It returns what `fn` returns and awaits a promise.
3. Use `Perf.start(name)` and `end()` when the start and the end are in different callbacks.
4. Count events with `Perf.count(name)`. Put request data that only logs should see in `fields`.

```ts sample
import { Measure, Perf } from '@spinajs/log';

declare function fetchRates(currency: string): Promise<number>;
declare function renderPdf(html: string): Promise<Buffer>;

export class InvoiceService {
  protected rates = new Map<string, number>();

  @Measure('invoice.render')
  public async render(invoiceId: string, currency: string): Promise<Buffer> {
    const rate = await this.rate(currency);
    const html = await Perf.measure('invoice.template', () => `<h1>Invoice ${invoiceId}</h1><p>rate ${rate}</p>`);

    return Perf.measure('invoice.pdf', () => renderPdf(html), { fields: { invoiceId } });
  }

  protected async rate(currency: string): Promise<number> {
    const cached = this.rates.get(currency);
    if (cached !== undefined) {
      Perf.count('invoice.rate_cache_hit');
      return cached;
    }

    Perf.count('invoice.rate_cache_miss');
    const span = Perf.start('invoice.rate_fetch');
    try {
      const rate = await fetchRates(currency);
      this.rates.set(currency, rate);
      return rate;
    } finally {
      span.end({ currency });
    }
  }
}
```

5. Read the numbers. Prometheus gets one histogram and one counter keyed by `name`:

```text
perf_span_duration_ms_bucket{le="250",name="invoice.render"} 17
perf_span_duration_ms_bucket{le="250",name="invoice.pdf"} 15
perf_events_total{name="invoice.rate_cache_miss"} 3
```

```promql
histogram_quantile(0.95, sum by (le, name) (rate(perf_span_duration_ms_bucket{name=~"invoice\\..*"}[5m])))
```

For a quick look at one replica, `GET /telemetry/perf` returns the aggregate, spans sorted by total time:

```bash
curl -H "x-metrics-token: $METRICS_TOKEN" http://localhost:8080/telemetry/perf
```

```jsonc
{
  "truncated": false,
  "spans": [
    { "name": "invoice.render", "count": 18, "totalMs": 4210.7, "avgMs": 233.9, "maxMs": 611.2 },
    { "name": "invoice.pdf", "count": 18, "totalMs": 3902.4, "avgMs": 216.8, "maxMs": 590.3 }
  ],
  "events": [{ "name": "invoice.rate_cache_hit", "count": 15, "total": 15 }]
}
```

## How it works

```mermaid
sequenceDiagram
  participant Code as InvoiceService
  participant Perf
  participant Prom as PromMetricSink
  participant Mem as InMemoryPerfSink
  Code->>Perf: measure('invoice.pdf', fn)
  Perf->>Prom: collect(span)
  Prom->>Prom: perf_span_duration_ms{name}.observe()
  Perf->>Mem: collect(span)
  Mem->>Mem: count, totalMs, maxMs per name
  Perf->>Prom: onScopeEnd(rollup) when the request ends
  Prom->>Prom: perf_scope_total_ms{name}.observe()
```

- `Perf` hands every measurement to each registered `PerfSink`. `@spinajs/telemetry` ships two: `PromMetricSink` writes the `perf_*` series on the shared `Metrics` registry, `InMemoryPerfSink` keeps the bounded JSON aggregate.
- `TelemetryBootstrapper` builds the sink list and calls `Perf.refreshSinks()`, so measurements reach the sinks from then on.
- Inside an HTTP request, `Perf` also sums each name per request. At the end of the request `PromMetricSink` observes those sums in `perf_scope_total_ms{name}`: the time one request spent in `orm.query`, for example. The ORM measures every query as `orm.query` already.

Details: [Perf bridge](../06-perf-bridge.md), and [`@spinajs/log` performance measurement](../../log/15-performance-measurement.md) for the facade itself.

## Variations

- **Database time per request**, from the built-in `orm.query` spans:

```promql
rate(perf_scope_total_ms_sum{name="orm.query"}[5m]) / rate(perf_scope_total_ms_count{name="orm.query"}[5m])
```

- **Export one bounded label as its own series.** Measurement `labels` are not exported; subclass `PromMetricSink` to add a series with the label you need. See [Perf bridge](../06-perf-bridge.md#prommetricsink-export-one-label-as-its-own-series).
- **Send the same measurements somewhere else.** Add a `PerfSink` of your own next to the shipped ones; see [Custom perf sinks](../07-custom-perf-sinks.md).
- **OpenTelemetry instead of, or next to, Prometheus.** `OtelPerfSink` from `@spinajs/telemetry-otel` exports every `Perf` measurement over OTLP when `otel.metrics.enabled` is `true`; see [Perf metrics](../../telemetry-otel/06-perf-metrics.md).
- **A bigger JSON view.** `telemetry.perf.maxNames` (default `200`) caps the names `/telemetry/perf` keeps; `telemetry.perf.enabled: false` turns the JSON view off. Neither changes the `perf_*` series.

## Pitfalls

- **A name built from request data is a new series per value**: ``Perf.measure(`report.${customerId}`, ...)`` creates one histogram per customer, and Prometheus keeps them all. Use a fixed name and put the id in `fields`, which only log sinks read.
- **`Perf.value()` is summed, not set.** `PromMetricSink` adds the value to `perf_events_total{name}`. For a level (queue depth, pool size) define a gauge; see [Publish your own business metrics](02-publish-business-metrics.md).
- **`/telemetry/perf` stops tracking new names at `maxNames`**, and `truncated` turns `true`. Names already tracked keep counting.
- **`PromMetricSink` records every measurement**, whatever `logger.perf.thresholds` says. Log noise and metric completeness are tuned separately.
- **Resolving a sink with `DI.resolve(PromMetricSink)` before the bootstrappers run** gives an instance `Perf` never calls. Leave the sinks to `TelemetryBootstrapper`.

## See also

- [Perf bridge](../06-perf-bridge.md)
- [Custom perf sinks](../07-custom-perf-sinks.md)
- [`@spinajs/log` performance measurement](../../log/15-performance-measurement.md)
- [Track latency, errors and Apdex per route](05-track-latency-and-apdex.md)
