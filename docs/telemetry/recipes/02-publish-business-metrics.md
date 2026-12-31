# Publish your own business metrics

Declare counters, histograms and gauges for your domain (orders, signups, invoice value) on the shared `Metrics` registry. They render on `GET /metrics` next to the built-in `http_*` and `perf_*` series, so one scrape and one dashboard cover both.

## When to use

- Product numbers belong next to the technical ones: orders per channel, failed payments, order value.
- A value is cheap to read at scrape time (queue length, cache size) and should not be pushed on every change.
- Every series should carry the build version or region.

## What you need

- Packages: `@spinajs/telemetry` (for the endpoint), `@spinajs/di`. A library that should not depend on the HTTP stack uses `@spinajs/telemetry-common` instead; it holds the same `Metrics` class.
- The endpoint set up as in [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md).

## Steps

1. Describe the metric set once, in a constant, and ask for it when you record. `defineMetrics(prefix, defs)` names each metric `${prefix}_${name}` and returns them keyed by the unprefixed name. The first call builds the metrics, later calls return the same ones.
2. Inject `Metrics` into the service, and wrap `defineMetrics()` in `try`/`catch`, so a metrics failure can never fail an order.
3. Narrow each entry to its prom-client type and record.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry';
import type { Counter, Gauge, Histogram, MetricDef, MetricMap } from '@spinajs/telemetry';

const ORDER_METRICS: MetricDef[] = [
  { name: 'created_total', help: 'Orders created', type: 'counter', labelNames: ['channel'] },
  { name: 'failed_total', help: 'Orders whose payment failed', type: 'counter', labelNames: ['reason'] },
  { name: 'value_eur', help: 'Order value in EUR', type: 'histogram', buckets: [10, 50, 100, 500, 1000, 5000] },
  { name: 'awaiting_payment', help: 'Orders waiting for payment', type: 'gauge' },
];

@Injectable()
export class OrderService {
  @Autoinject(Metrics)
  protected metrics!: Metrics;

  protected awaiting = 0;

  public place(channel: 'web' | 'mobile', valueEur: number): void {
    this.awaiting++;
    const m = this.orderMetrics();
    (m?.['created_total'] as Counter<string> | undefined)?.inc({ channel });
    (m?.['value_eur'] as Histogram<string> | undefined)?.observe(valueEur);
    (m?.['awaiting_payment'] as Gauge<string> | undefined)?.set(this.awaiting);
  }

  public paymentFailed(reason: 'declined' | 'timeout' | 'fraud'): void {
    this.awaiting--;
    const m = this.orderMetrics();
    (m?.['failed_total'] as Counter<string> | undefined)?.inc({ reason });
    (m?.['awaiting_payment'] as Gauge<string> | undefined)?.set(this.awaiting);
  }

  protected orderMetrics(): MetricMap | null {
    try {
      return this.metrics.defineMetrics('orders', ORDER_METRICS);
    } catch {
      return null;
    }
  }
}
```

4. Scrape and query. `GET /metrics` now carries `orders_created_total{channel="web"}`, `orders_value_eur_bucket{le="100"}` and the others.

```promql
sum by (channel) (rate(orders_created_total[1h]))
sum(rate(orders_failed_total[15m])) / sum(rate(orders_created_total[15m]))
```

## How it works

- `Metrics` is a DI singleton over its own prom-client `Registry`, never prom-client's global one. Every package that publishes metrics resolves the same instance, and `MetricsController` renders it on `GET /metrics`.
- `defineMetrics()` builds one prom-client metric per definition. A histogram without `buckets` gets 1 to 10; a summary takes `percentiles`. An unknown `type` throws, and a failing call leaves the registry as it was.
- A second call with the same definitions returns the existing metrics with their values. A name taken by another definition throws.

See [Prometheus registry](../02-prometheus-registry.md) and, for the library side, [Metric definitions](../../telemetry-common/02-metric-definitions.md).

## Variations

- **Read the value at scrape time.** For metrics `MetricDef` cannot describe, use the raw registry. prom-client runs `collect()` on every render:

```ts sample
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry';
import { Gauge } from 'prom-client';

declare function pendingInvoices(): number;

const REGISTERED = new WeakSet<Metrics>();

export function registerInvoiceQueueGauge(): void {
  const metrics = DI.resolve(Metrics);
  if (REGISTERED.has(metrics)) return;

  new Gauge({
    name: 'invoices_pending',
    help: 'Invoices waiting to be sent',
    registers: [metrics.getRegistry()],
    collect() {
      this.set(pendingInvoices());
    },
  });
  REGISTERED.add(metrics);
}
```

- **Publish build information at startup.** A bootstrapper of your own sets a constant gauge; it does not depend on the order of the bootstrapper list, because `Metrics` builds on first resolve.

```ts sample
import { Autoinject, Bootstrapper, Injectable } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry';
import type { Gauge } from '@spinajs/telemetry';

@Injectable(Bootstrapper)
export class BuildInfoBootstrapper extends Bootstrapper {
  @Autoinject(Metrics)
  protected metrics!: Metrics;

  public bootstrap(): void {
    const { info } = this.metrics.defineMetrics('app', [{ name: 'info', help: 'Build information, always 1', type: 'gauge', labelNames: ['version', 'commit'] }]);
    (info as Gauge<string>).set({ version: process.env.APP_VERSION ?? 'dev', commit: process.env.GIT_SHA ?? 'unknown' }, 1);
  }
}
```

- **A label on every series.** `metrics.getRegistry().setDefaultLabels({ region: 'eu-central-1' })` adds `region` to every metric of the registry, the built-in ones included. See [Registry access](../../telemetry-common/04-registry-access.md).
- **Quantiles computed in the app.** `{ type: 'summary', percentiles: [0.5, 0.95, 0.99] }`. Prefer a histogram when you run several replicas: summaries cannot be aggregated across processes.
- **Share prom-client's global registry** with a third-party library: subclass `Metrics` and register it as `Metrics` before the first resolve; see [Prometheus registry](../02-prometheus-registry.md#metrics-share-the-process-wide-default-registry).

## Pitfalls

- **Every distinct label value is a new series, forever.** Nothing caps them. Use fixed vocabularies (`channel`, `reason`), never ids, emails or raw URLs.
- **Prefixes are shared.** `http`, `perf`, `orm` and `socket` are taken; a second metric under the same full name with another definition throws.
- **A module-level `const metrics = DI.resolve(Metrics)` goes stale** after `DI.clearCache()`, which builds a fresh, empty registry. Inject it into the service, as above, or resolve it when you record.
- **Name the unit in the metric name** (`_eur`, `_ms`, `_total`); Prometheus has no unit field to fall back on.

## See also

- [Prometheus registry](../02-prometheus-registry.md)
- [`@spinajs/telemetry-common`](../../telemetry-common/README.md)
- [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md)
- [Time code paths with Perf](03-time-code-paths.md)
