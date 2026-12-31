# Export traces and metrics to an OpenTelemetry Collector

`@spinajs/telemetry-otel` sends two signals over OTLP/HTTP: every span of the process (HTTP, policy, authz, ORM, queue and yours) and every `Perf` measurement as an OpenTelemetry metric. This recipe points both at your collector, names the service once for both, and makes sure a short-lived job exports before it exits.

## When to use

- You run an OpenTelemetry Collector, or a hosted backend that accepts OTLP/HTTP, and want SpinaJS traces and metrics there.
- You want the framework's `Perf` numbers (`orm.query`, `email.sent`, your own counters) in the same backend as the traces, without a Prometheus scrape.
- A CLI command or a scheduled job must not lose its spans when the process exits.

## What you need

- Packages: `@spinajs/telemetry-otel`, `@spinajs/tracing`, `@spinajs/configuration`, `@spinajs/di`; `@spinajs/log` for `Perf`.
- Tracing enabled in `@spinajs/tracing` (the default) and not owned by an OpenTelemetry SDK of your own; see [Configure tracing](../../tracing/recipes/02-configure-tracing.md).
- An OTLP/HTTP endpoint for traces and one for metrics, path included (`/v1/traces`, `/v1/metrics`).

## Steps

1. Name the service under `tracing` and turn on both exports under `otel`, for example in `config/otel.js`. Set both endpoints there, or in the environment (see [Variations](#variations)).

```js
export default {
  tracing: {
    serviceName: 'pricing-api',
    resourceAttributes: {
      'deployment.environment.name': 'production',
      'service.version': '2.4.0',
    },
  },
  otel: {
    enabled: true,
    endpoint: 'http://otel-collector:4318/v1/traces',
    metrics: {
      enabled: true,
      endpoint: 'http://otel-collector:4318/v1/metrics',
      exportIntervalMs: 15_000,
    },
  },
};
```

2. Run the bootstrappers in your entry point, as an HTTP application does; the trace export starts once `Configuration` is resolved. A job that runs none, as the one below, resolves `OtelTracing` after `Configuration`, which attaches the OTLP span processor.
3. Check `active`. It is `false` when `otel.enabled` is off, `tracing.enabled` is `false`, another SDK owns tracing, or the exporter could not be built from `otel.endpoint`; the `otel` logger says which.
4. Measure with `Perf` as usual. The `OtelPerfSink` this package registers turns each measurement into a metric; it starts at the first one.
5. Call `DI.dispose()` before a short-lived process exits. It exports the spans still buffered and the metrics of the last interval.

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Perf } from '@spinajs/log';
import { OtelTracing } from '@spinajs/telemetry-otel';
import { withSpan } from '@spinajs/tracing';

interface PriceRow {
  sku: string;
  cents: number;
}

declare function savePrice(row: PriceRow): Promise<void>;

export async function startTelemetry(): Promise<OtelTracing> {
  await DI.resolve(Configuration);

  const tracing = await DI.resolve(OtelTracing);
  if (!tracing.active) {
    console.warn('traces are not exported: see the warning of the otel logger');
  }
  return tracing;
}

export async function importPrices(rows: PriceRow[]): Promise<void> {
  await startTelemetry();

  try {
    await withSpan('prices.import', { attributes: { 'import.rows': rows.length } }, async (span) => {
      for (const row of rows) {
        await Perf.measure('prices.save', () => savePrice(row), { labels: { source: 'csv' } });
      }
      span.addEvent('prices.saved');
      Perf.count('prices.imported', rows.length, { source: 'csv' });
    });
  } finally {
    // The batch timers would fire after the process is gone.
    await DI.dispose();
  }
}
```

## How it works

1. `OtelTracing.resolve()` calls `start()`. With `otel.enabled: true` it adds a `BatchSpanProcessor` over an `OTLPTraceExporter({ url: otel.endpoint })` to the hub of the `@spinajs/tracing` provider. From then on every sampled span of the process records and is exported in batches: those of the framework and those of `withSpan()`.
2. The span resource is `service.name` from `tracing.serviceName` plus `tracing.resourceAttributes`. No resource detector runs: `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` are not read.
3. `Perf` hands each measurement to every registered `PerfSink`. `OtelPerfSink` builds its own `MeterProvider` at the first measurement after the configuration resolved, with the same resource as the traces, and exports every `otel.metrics.exportIntervalMs`.
4. `Perf.count` becomes a counter, `Perf.measure` and `Perf.start` a histogram in `ms`, `Perf.value` a gauge. Only the name, the value and the `labels` leave the process; `fields`, the request id and the error stay in the logs.
5. `DI.dispose()` disposes both services: `OtelTracing` detaches its processor, which flushes it; `OtelPerfSink` exports what is left and waits for that at most 5 s.

The full flow, the redaction of the endpoint in log lines and the behaviour of a slow collector are in [Tracing service](../01-tracing-service.md) and [Perf metrics](../06-perf-metrics.md).

## Variations

- **Endpoint from the environment.** Leave out `otel.endpoint` and `otel.metrics.endpoint` and set the standard variable; the exporters add `/v1/traces` and `/v1/metrics` to it. `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` set one signal each, path included.

```dotenv
OTEL_EXPORTER_OTLP_ENDPOINT="http://otel-collector:4318"
```

- **A hosted backend with an API key.** Put the key in the exporter's environment variables, never in the endpoint URL: userinfo and a query string in the URL are not sent.

```dotenv
OTEL_EXPORTER_OTLP_TRACES_HEADERS="authorization=Bearer <your-ingest-token>"
OTEL_EXPORTER_OTLP_METRICS_HEADERS="authorization=Bearer <your-ingest-token>"
```

  To read the traces header from config instead, subclass `OtelTracing` as in [Send traces with an auth header from config](../04-customizing-the-tracing-service.md#send-traces-with-an-auth-header-from-config).
- **Fewer traces.** Sampling is a `tracing.*` setting shared by every exporter: `tracing: { sampler: { type: 'parent-ratio', ratio: 0.1 } }`. See [Configure tracing](../../tracing/recipes/02-configure-tracing.md). It does not thin out metrics.
- **Metrics without traces, or traces without metrics.** `otel.enabled` and `otel.metrics.enabled` are independent. Metrics are exported also when `otel.enabled` or `tracing.enabled` is `false`.
- **Export only in production.** Keep `enabled: false` in the base file and turn it on in an environment file; see [Environments](../../configuration/02-environments.md).
- **Logs to the same collector.** Logs do not go through this package; use [`@spinajs/log-otlp`](../../log-otlp/README.md) or the [Ship logs to a service](../../log/recipes/06-ship-logs-to-a-service.md) recipe.
- **Filter or duplicate spans.** Wrap the OTLP processor in your own `SpanProcessor`; see [Span processors](../03-span-processors.md).

## Pitfalls

- **No endpoint at all.** Without the config keys and without the variables, both signals go to `http://localhost:4318`. The `otel export started` line of the `otel` logger names the endpoint in use.
- **Config wins over the environment.** A variable has no effect on a signal whose endpoint is set in config.
- **No bootstrappers, no resolve, no export.** Importing the package does not start the trace export. A process that neither runs the bootstrappers nor resolves `OtelTracing` (or `LongSpanRegistry`, which injects it) exports no span.
- **An external SDK.** When your own OpenTelemetry SDK registered the global provider first, `start()` logs `otel export not started` and stays inactive. Add the OTLP exporter to that SDK instead.
- **A job that exits at once.** Spans wait up to 5 s in the batch, metrics up to `exportIntervalMs`. Without `DI.dispose()` (or `tracing.flush()`) they are lost.
- **Ids in `Perf` labels.** Each metric keeps at most 100 label sets; the rest fold into one overflow series. Label with a source, a driver or a domain, never a user or order id.
- **One line per outage.** The `otel` logger warns once when the collector stops answering, for traces and for metrics, and stays quiet until an export succeeds. The spans of the outage are lost; see [When the collector is down or slow](../01-tracing-service.md#when-the-collector-is-down-or-slow).

## See also

- [Tracing service](../01-tracing-service.md)
- [Perf metrics](../06-perf-metrics.md)
- [Time code paths with Perf](../../telemetry/recipes/03-time-code-paths.md)
- [Trace a unit of work with `withSpan`](../../tracing/recipes/01-trace-your-own-code.md)
- [Trace a flow that spans several handlers](02-trace-a-flow-across-handlers.md)
