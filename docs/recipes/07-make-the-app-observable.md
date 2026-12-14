# Make the app observable: logs, traces and metrics

Wire the three signals once and get them for every request, query and job: structured logs routed per environment, traces exported over OTLP with your own spans next to the framework's, Prometheus metrics on `/metrics`, and health and readiness probes for the orchestrator. Log lines carry the trace id, so a slow request in a dashboard leads to its trace and its log lines.

## When to use

- The app goes to production and someone will be paged when it misbehaves.
- You want to know which route, query or job is slow, and why, without adding timing code everywhere.
- A load balancer or Kubernetes needs liveness and readiness probes.

## What you need

- Packages: `@spinajs/log`, `@spinajs/tracing` (installed with `@spinajs/http`), `@spinajs/telemetry-otel`, `@spinajs/telemetry`, `@spinajs/authz-rbac` (the scrape token gets a shipped RBAC role)
- An OTLP/HTTP endpoint for traces: an OpenTelemetry Collector, Grafana Tempo, Honeycomb, highlight.io.
- A Prometheus that scrapes the app, and a secret for it in `METRICS_TOKEN`.

## Steps

1. Route the logs. Development prints readable lines; production writes JSON to stdout for the log shipper. An environment file replaces the `targets` and `rules` arrays of the shared file.

```js
// config/logger.js
export default {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget', layout: '${time} ${level} ${message} (${logger})' }],
    rules: [{ name: '*', level: 'debug', target: 'Console' }],
  },
};
```

```js
// config/logger.prod.js
export default {
  logger: {
    targets: [{ name: 'Json', type: 'JsonTarget', stream: 'stdout' }],
    rules: [{ name: '*', level: 'info', target: 'Json' }],
  },
};
```

2. Name the service, sample the traces, export them, and open the metrics endpoint:

```js
// config/observability.js
export default {
  tracing: {
    serviceName: 'shop-api',
    resourceAttributes: { 'deployment.environment.name': 'production', 'service.version': process.env.APP_VERSION ?? 'dev' },
    // a trace that starts here is recorded at 20%; a sampled caller stays sampled
    sampler: { type: 'parent-ratio', ratio: 0.2 },
  },
  otel: {
    enabled: true,
    endpoint: 'http://otel-collector:4318/v1/traces',
  },
  telemetry: {
    auth: { token: process.env.METRICS_TOKEN ?? '' },
    health: { version: process.env.APP_VERSION },
  },
};
```

3. Import the packages in the app entry and resolve `OtelTracing` after the configuration. Its `resolve()` attaches the OTLP exporter to the shared tracer provider; `DI.dispose()` flushes it on shutdown.

```ts sample
import '@spinajs/telemetry';
import '@spinajs/telemetry-otel';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { Controllers, HttpServer } from '@spinajs/http';
import { OtelTracing } from '@spinajs/telemetry-otel';

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(OtelTracing);
  await DI.resolve(Controllers);
  await (await DI.resolve(HttpServer)).start();

  process.once('SIGTERM', () => void DI.dispose());
}

void main();
```

4. Instrument your own code where the framework cannot see inside: a log line with fields, a span around each phase, and a business metric.

```ts sample
import { DI, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { Metrics } from '@spinajs/telemetry';
import type { Counter, Histogram, MetricMap } from '@spinajs/telemetry';
import { withSpan } from '@spinajs/tracing';

const DEFINED = new WeakMap<Metrics, MetricMap>();

function checkoutMetrics(): MetricMap | null {
  try {
    const metrics = DI.get(Metrics) ?? DI.resolve(Metrics);
    let map = DEFINED.get(metrics);
    if (!map) {
      map = metrics.defineMetrics('checkout', [
        { name: 'completed_total', help: 'Completed checkouts', type: 'counter', labelNames: ['payment'] },
        { name: 'value_eur', help: 'Checkout value in EUR', type: 'histogram', buckets: [10, 50, 100, 500, 1000] },
      ]);
      DEFINED.set(metrics, map);
    }
    return map;
  } catch {
    // a metrics failure never fails a checkout
    return null;
  }
}

@Singleton()
@Injectable()
export class CheckoutService {
  @Logger('shop.checkout')
  protected Log: Log;

  public async checkout(cartId: number, payment: 'card' | 'transfer'): Promise<number> {
    return withSpan('checkout', { attributes: { 'cart.id': cartId, 'payment.method': payment } }, async (span) => {
      const total = await withSpan('checkout.price', {}, async () => this.price(cartId));
      span.setAttribute('checkout.total_eur', total);

      await withSpan('checkout.charge', {}, async () => this.charge(cartId, total));

      const m = checkoutMetrics();
      (m?.['completed_total'] as Counter<string> | undefined)?.inc({ payment });
      (m?.['value_eur'] as Histogram<string> | undefined)?.observe(total);

      this.Log.info({ cartId, total }, 'cart ${cartId} checked out for ${total} EUR');
      return total;
    });
  }

  protected async price(cartId: number): Promise<number> {
    return cartId * 10;
  }

  protected async charge(_cartId: number, _total: number): Promise<void> {}
}
```

5. Tell the orchestrator when the app can take traffic. Every registered `HealthCheck` runs on `GET /telemetry/ready`:

```ts sample
import { Injectable } from '@spinajs/di';
import { HealthCheck } from '@spinajs/telemetry';
import type { IHealthResult } from '@spinajs/telemetry';

declare function pingPaymentGateway(signal: AbortSignal): Promise<void>;

@Injectable(HealthCheck)
export class PaymentGatewayCheck extends HealthCheck {
  public Name = 'payment-gateway';

  public async check(): Promise<IHealthResult> {
    const started = Date.now();
    await pingPaymentGateway(AbortSignal.timeout(800));
    const ms = Date.now() - started;
    return ms > 300 ? { status: 'degraded', message: `slow: ${ms} ms`, data: { ms } } : { status: 'up', data: { ms } };
  }
}
```

6. Point Prometheus at `/metrics` with the token as a Bearer header, and check by hand:

```sh
curl -H "Authorization: Bearer $METRICS_TOKEN" localhost:3000/metrics | grep checkout_
curl localhost:3000/telemetry/health
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant H as HTTP server span
  participant S as CheckoutService
  participant L as Log targets
  participant P as Tracer provider hub
  participant M as Metrics registry
  C->>H: POST /checkout (traceparent)
  H->>S: checkout() inside the request span
  S->>P: checkout, checkout.price, checkout.charge spans
  S->>M: checkout_completed_total, checkout_value_eur
  S->>L: info line with traceId and spanId
  P->>P: BatchSpanProcessor exports over OTLP
  Note over M: Prometheus scrapes GET /metrics
```

- `@spinajs/tracing` owns one tracer provider per process. HTTP, policies, authz, ORM queries and queue jobs start spans on it; `withSpan()` makes your span a child of the active one, so the request span holds the whole checkout. See [Trace your own code](../tracing/recipes/01-trace-your-own-code.md) and [Configure tracing](../tracing/recipes/02-configure-tracing.md).
- `OtelTracing` adds a batching OTLP processor to that provider; it exports what the sampler chose to record. See [`@spinajs/telemetry-otel`](../telemetry-otel/README.md).
- A log entry takes the trace and span ids from the active span, and the tenant id when a tenant is in scope. Rules route each logger name and level to targets; code never names a target. See [Route logs per environment](../log/recipes/02-route-logs-per-environment.md).
- `@spinajs/telemetry` times every request (`http_requests_total`, `http_request_duration_ms`), serves the registry on `/metrics`, and runs the health checks. The scrape token becomes the principal `service:telemetry`, which the shipped `telemetry` role lets read the endpoints. See [Scrape metrics with Prometheus](../telemetry/recipes/01-scrape-metrics-with-prometheus.md).

## Variations

- **Trace context across a queue or an HTTP call.** `injectTraceContext(headers)` and `extractTraceContext()` of `@spinajs/tracing` carry `traceparent`; see [Propagate trace context](../tracing/recipes/04-propagate-trace-context.md).
- **Fields on every line of a job.** `LogContext.with({ jobId }, fn)` adds fields to every log call inside `fn`; see [Add request context to logs](../log/recipes/04-add-request-context.md).
- **Ship logs over OTLP or to Loki.** [`@spinajs/log-otlp`](../log-otlp/README.md) and [`@spinajs/log-source-graphana-loki`](../log-source-graphana-loki/README.md) add targets.
- **Find slow code first.** The framework's `Perf` measurements appear as `perf_*` series; see [Find slow code](../log/recipes/08-find-slow-code.md) and [Track latency and Apdex](../telemetry/recipes/05-track-latency-and-apdex.md).
- **One span for a long process.** `LongSpanRegistry` keeps a span open across handlers, for example one per payment; see [Long-lived spans](../telemetry-otel/02-long-lived-spans.md).
- **The tenant on every span.** [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md).

## Pitfalls

- **No processor, no traces.** Tracing is on by default but records nothing until a processor is attached: resolve `OtelTracing` with `otel.enabled: true`, or add your own processor.
- **Resolve `Configuration` before the first log line.** Until then `DI.resolve(Log, ...)` returns a buffering proxy.
- **An empty scrape token.** With `telemetry.auth.token` empty no `service:telemetry` principal is made, so a scraper that sends a token gets 401. `/telemetry/health` stays a public liveness probe; `/metrics` and the other data endpoints are guarded.
- **Labels with unbounded values.** A user id or a URL as a metric label creates a series per value. Use route templates, enums and status codes.
- **Secrets in span attributes and logs.** Attributes and fields are exported as written; never put tokens, passwords or full signed URLs in them.

## See also

- [log recipes](../log/recipes/README.md)
- [tracing recipes](../tracing/recipes/README.md)
- [telemetry recipes](../telemetry/recipes/README.md)
- [Add readiness checks](../telemetry/recipes/04-add-readiness-checks.md)
