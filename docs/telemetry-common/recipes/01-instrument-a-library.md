# Publish metrics from a library without the HTTP stack

Give a reusable package (a payment client, a mailer, an import module) its own Prometheus metrics while it depends on `@spinajs/telemetry-common` only. The metrics land in the shared `Metrics` registry, so any app that serves `/metrics` shows them with no wiring.

## When to use

- You write a library that other SpinaJS apps install, and it must not pull in `@spinajs/http`, `@spinajs/log` or `@spinajs/configuration` through `@spinajs/telemetry`.
- One package of your own app (a domain module, a worker) should own a metric set with fixed names that dashboards and tests can rely on.
- A metric failure must never fail the call it measures.

For metrics of an app that already depends on `@spinajs/telemetry`, [Publish your own business metrics](../../telemetry/recipes/02-publish-business-metrics.md) is the shorter path.

## What you need

- Packages: `@spinajs/telemetry-common` and `@spinajs/di`, at the same version as the app's other `@spinajs/*` packages, so the app installs one copy of `Metrics`.
- No configuration. The app decides where the metrics are served: `GET /metrics` of [`@spinajs/telemetry`](../../telemetry/recipes/01-scrape-metrics-with-prometheus.md), or a [bare scrape server or a Pushgateway](02-expose-metrics-without-http.md).

## Steps

1. Add the dependency to the library's `package.json`. No `prom-client` dependency is needed while the library only defines and records metrics: `Counter`, `Gauge`, `Histogram`, `Summary` and `Registry` are re-exported as types.

```json
{
  "name": "@acme/payments-client",
  "dependencies": {
    "@spinajs/di": "3.0.23",
    "@spinajs/telemetry-common": "3.0.23"
  }
}
```

2. Declare the metric set once, as exported constants, and build it once per `Metrics` instance. The accessor returns `null` instead of throwing, so callers record with optional chaining.

```ts sample
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry-common';
import type { MetricDef, MetricMap } from '@spinajs/telemetry-common';

export const PAYMENTS_METRIC_PREFIX = 'payments';
export const PAYMENTS_KEY_REQUESTS = 'requests_total';
export const PAYMENTS_KEY_REQUEST_SECONDS = 'request_seconds';

// Full names, as they appear in the Prometheus text: for dashboards and tests.
export const PAYMENTS_METRIC_REQUESTS = `${PAYMENTS_METRIC_PREFIX}_${PAYMENTS_KEY_REQUESTS}`;
export const PAYMENTS_METRIC_REQUEST_SECONDS = `${PAYMENTS_METRIC_PREFIX}_${PAYMENTS_KEY_REQUEST_SECONDS}`;

const PAYMENTS_METRIC_DEFS: MetricDef[] = [
  {
    name: PAYMENTS_KEY_REQUESTS,
    help: 'Calls to the payment provider, by operation and outcome',
    type: 'counter',
    labelNames: ['operation', 'outcome'],
  },
  {
    name: PAYMENTS_KEY_REQUEST_SECONDS,
    help: 'Seconds spent waiting for the payment provider',
    type: 'histogram',
    labelNames: ['operation'],
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  },
];

const DEFINED = new WeakMap<Metrics, MetricMap>();

export function paymentsMetrics(): MetricMap | null {
  try {
    const service = DI.get(Metrics) ?? DI.resolve(Metrics);
    let map = DEFINED.get(service);

    if (!map) {
      map = service.defineMetrics(PAYMENTS_METRIC_PREFIX, PAYMENTS_METRIC_DEFS);
      DEFINED.set(service, map);
    }

    return map;
  } catch {
    return null;
  }
}
```

3. Record around the code you measure. Narrow each map entry to its prom-client type; the map itself is typed `AnyMetric`.

```ts sample
import type { Counter, Histogram, MetricMap } from '@spinajs/telemetry-common';

declare function paymentsMetrics(): MetricMap | null;
declare const PAYMENTS_KEY_REQUESTS: string;
declare const PAYMENTS_KEY_REQUEST_SECONDS: string;

export type PaymentOperation = 'charge' | 'refund';

export async function measuredCall<T>(operation: PaymentOperation, call: () => Promise<T>): Promise<T> {
  const map = paymentsMetrics();
  const requests = map?.[PAYMENTS_KEY_REQUESTS] as Counter<string> | undefined;
  const stopTimer = (map?.[PAYMENTS_KEY_REQUEST_SECONDS] as Histogram<string> | undefined)?.startTimer({ operation });

  try {
    const result = await call();
    requests?.inc({ operation, outcome: 'ok' });
    return result;
  } catch (err) {
    requests?.inc({ operation, outcome: 'error' });
    throw err;
  } finally {
    stopTimer?.();
  }
}

export class PaymentsClient {
  constructor(protected baseUrl: string) {}

  public async charge(customerId: string, amountCents: number): Promise<void> {
    await measuredCall('charge', async () => {
      const res = await fetch(`${this.baseUrl}/charges`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, amountCents }),
      });

      if (!res.ok) {
        throw new Error(`payment provider answered ${res.status}`);
      }
    });
  }
}
```

4. Test the metrics in the library's own suite. `DI.clearCache()` drops the `Metrics` singleton, so the next resolve builds an empty registry, and the `WeakMap` builds a fresh set on it. Read the value from the registry by its full name instead of parsing the text output.

```ts sample
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry-common';
import type { Counter } from '@spinajs/telemetry-common';

declare function measuredCall<T>(operation: 'charge' | 'refund', call: () => Promise<T>): Promise<T>;
declare const PAYMENTS_METRIC_REQUESTS: string;

export async function failedRefundIsCounted(): Promise<void> {
  DI.clearCache();

  await measuredCall('refund', () => Promise.reject(new Error('declined'))).catch(() => undefined);

  const registry = DI.resolve(Metrics).getRegistry();
  const counter = registry.getSingleMetric(PAYMENTS_METRIC_REQUESTS) as Counter<string> | undefined;
  if (!counter) {
    throw new Error(`${PAYMENTS_METRIC_REQUESTS} is not registered`);
  }

  const { values } = await counter.get();
  const failed = values.find((v) => v.labels.operation === 'refund' && v.labels.outcome === 'error');

  if (failed?.value !== 1) {
    throw new Error(`expected one failed refund, got ${failed?.value ?? 0}`);
  }
}
```

5. Use the library in an app. When the app runs `@spinajs/telemetry`, `GET /metrics` now carries `payments_requests_total{operation="charge",outcome="ok"}` and the `payments_request_seconds_bucket` series. Nothing is registered by the app.

```promql
sum by (operation) (rate(payments_requests_total{outcome="error"}[5m]))
histogram_quantile(0.95, sum by (le, operation) (rate(payments_request_seconds_bucket[5m])))
```

## How it works

- Importing `@spinajs/telemetry-common` registers `Metrics` as a singleton in the root DI container. `@spinajs/telemetry` re-exports the same class, so the library, `@spinajs/orm`, `@spinajs/http-socket` and the `/metrics` endpoint all write to and read from one private prom-client registry.
- `defineMetrics(prefix, defs)` names each metric `${prefix}_${def.name}` and returns them keyed by the unprefixed name. A name that already exists is removed and rebuilt at zero, which is why the set is built once per instance.
- The `WeakMap` keyed by the `Metrics` instance follows the singleton: after `DI.clearCache()` the old entry is unreachable, and the next call defines the set on the new registry.
- `@spinajs/orm` (`ormMetrics()`) and `@spinajs/http-socket` (`socketMetrics()`) use this exact pattern.

See [Metric definitions](../02-metric-definitions.md#publish-metrics-from-a-library) and [Metrics service](../01-metrics-service.md).

## Variations

- **Percentiles computed in the process.** `{ type: 'summary', percentiles: [0.5, 0.9, 0.99] }`. A histogram aggregates across replicas, a summary does not; prefer the histogram in a library.
- **A value read at scrape time** (pool size, cache entries). `MetricDef` has no `collect` callback; register a prom-client `Gauge` with `collect()` on `getRegistry()`. This needs a direct `prom-client` dependency (`^14.2.0`). See [Registry access](../04-registry-access.md#report-queue-depth-at-scrape-time).
- **Typed helpers instead of casts at every call site**, as `@spinajs/orm` exports `ormGauge(map, key)` and `ormHistogram(map, key)`:

```ts sample
import type { Counter, MetricMap } from '@spinajs/telemetry-common';

export function paymentsCounter(map: MetricMap, key: string): Counter<string> {
  return map[key] as Counter<string>;
}
```

## Pitfalls

- **A `new Registry()` or prom-client's global `register` is invisible.** `render()` reads only the private registry of `Metrics`. Always build through `defineMetrics()` or `getRegistry()`.
- **The default histogram buckets are 1 to 10.** A seconds histogram of fast calls without `buckets` puts every sample in the first bucket. Pass buckets that fit the unit in the name.
- **Prefixes are global.** `http`, `perf`, `orm`, `socket` and `scheduler` are taken; a second set with the same full name replaces the first one silently. Use the library's own name.
- **The re-exported prom-client classes are types only.** `instanceof Counter` or `new Gauge()` with an import from `@spinajs/telemetry-common` does not compile; add `prom-client` for runtime use.
- **`const metrics = DI.resolve(Metrics)` at module level goes stale** after `DI.clearCache()`. Resolve inside the accessor, as above.
- **Label values must stay bounded.** `operation` and `outcome` are fixed lists; a customer id as a label creates one series per customer.

## See also

- [Metric definitions](../02-metric-definitions.md)
- [Registry access](../04-registry-access.md)
- [Expose metrics from a worker or a batch job](02-expose-metrics-without-http.md)
- [Publish your own business metrics](../../telemetry/recipes/02-publish-business-metrics.md)
- [ORM observability](../../orm/13-observability-and-resilience.md): the `orm_*` set built this way
