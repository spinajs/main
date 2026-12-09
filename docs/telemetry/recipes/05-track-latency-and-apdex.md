# Track latency, errors and Apdex per route

Every request is already timed. Set the Apdex threshold to your latency target, read the lifetime, rolling and per-route statistics as JSON, and query percentiles and error ratios from Prometheus. When the default route labels split one endpoint into several series, group them with a small middleware subclass.

## When to use

- You have a latency target (eg. 200 ms) and want one number that says how often you meet it.
- You need to find the slowest or most failing routes on a running replica without a Prometheus setup.
- Versioned paths (`/v1/orders/:id`, `/v2/orders/:id`) or probe traffic skew the per-route numbers.

## What you need

- Packages: `@spinajs/telemetry`, `@spinajs/http`.
- A caller allowed to read the data endpoints, eg. the scrape token from [Scrape your app with Prometheus](01-scrape-metrics-with-prometheus.md).

## Steps

1. Set the Apdex threshold to your target and put histogram edges around it. A response is satisfied up to the threshold, tolerated up to four times it, and frustrated above that or with any 4xx or 5xx status.

```ts sample
// src/config/telemetry.ts
export default {
  telemetry: {
    apdexThresholdMs: 200,
    buckets: [25, 50, 100, 200, 400, 800, 1600, 5000],
    timeline: { length: 60, bucketMs: 60_000 },
    routes: { maxEntries: 500 },
  },
};
```

2. Read the statistics of one replica. `stats` gives lifetime totals and the timeline, `timeline?buckets=N` the last N minutes with their time windows, `routes` the breakdown per method and route.

```bash
curl -H "x-metrics-token: $METRICS_TOKEN" http://localhost:8080/telemetry/stats
curl -H "x-metrics-token: $METRICS_TOKEN" "http://localhost:8080/telemetry/timeline?buckets=5"
curl -H "x-metrics-token: $METRICS_TOKEN" http://localhost:8080/telemetry/routes
```

```jsonc
// GET /telemetry/routes
{
  "truncated": false,
  "routes": [
    {
      "method": "GET",
      "route": "/orders/:id",
      "stats": { "requests": 1840, "errors": 12, "server_error": 3, "avg_time": 61.4, "max_time": 1290.2, "apdex_score": 0.97 /* ... */ }
    }
  ]
}
```

3. Group routes that are one endpoint. Subclass `TelemetryMiddleware`, change the label, and unregister the shipped middleware in the same module so only yours runs. This one also leaves the probes out, so they neither count nor pull the average down.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { ServerMiddleware } from '@spinajs/http';
import type { IMiddlewareContext } from '@spinajs/http';
import { TelemetryMiddleware } from '@spinajs/telemetry';

const PROBES = new Set(['/telemetry/health', '/telemetry/ready']);

@Injectable(ServerMiddleware)
export class AppTelemetryMiddleware extends TelemetryMiddleware {
  public onBefore(ctx: IMiddlewareContext): void {
    if (PROBES.has(ctx.req.path)) return;
    super.onBefore(ctx);
  }

  protected routeLabel(ctx: IMiddlewareContext): string {
    return super.routeLabel(ctx).replace(/^\/v\d+(?=\/)/, '');
  }
}

DI.unregister(TelemetryMiddleware);
```

4. Alert from Prometheus. The same `route` label keys the histogram, so percentiles and error ratios come per route:

```promql
histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_ms_bucket[5m])))

sum by (route) (rate(http_requests_total{status=~"5.."}[5m]))
  / sum by (route) (rate(http_requests_total[5m])) > 0.05
```

## How it works

- `TelemetryMiddleware` runs on every request. `onBefore` starts a clock and the in-flight gauge; when the response finishes it records the histogram and the counter and calls `TelemetryStore.record(method, route, status, durationMs)`. An aborted request only lowers the gauge.
- `TelemetryStore` is the singleton that holds three aggregates: `RequestStats` (lifetime counters, Apdex), `Timeline` (a ring of `length` buckets, `bucketMs` wide) and `RouteStats` (per method and route, capped at `maxEntries`).
- The route label is the mounted route pattern, never the raw path. A request no route matched is `<unmatched>`, so a scanner cannot create series.
- `onFinish` acts only on requests `onBefore` started, which is why returning early in `onBefore` skips a request entirely.

See [HTTP request metrics](../03-http-request-metrics.md), [Request statistics](../05-request-statistics.md) and [Customizing the request middleware](../04-customizing-the-request-middleware.md).

## Variations

- **Keep the slowest requests.** Subclass `TelemetryStore`, override `record()` and call `super.record()` first, then `DI.register(MyStore).as(TelemetryStore)`; see [Request statistics](../05-request-statistics.md#telemetrystore-keep-the-last-slow-requests).
- **Compute Apdex offline**, eg. in a load-test report. `RequestStats` reads no clock and no DI:

```ts sample
import { RequestStats } from '@spinajs/telemetry';

export function apdexOf(samples: { status: number; ms: number }[], thresholdMs = 200): number {
  const stats = new RequestStats(thresholdMs);
  for (const s of samples) {
    stats.countRequest();
    stats.countResponse(s.status, s.ms);
  }
  return stats.apdex();
}
```

- **A metric of your own per request**, eg. throttled responses: override `ensureMetrics()` and `record()` in the same subclass, calling `super` first; see [Customizing the request middleware](../04-customizing-the-request-middleware.md#count-throttled-responses-per-route).
- **No per-route view.** `telemetry.routes.enabled: false` stops recording the breakdown; the Prometheus series keep their `route` label.

## Pitfalls

- **Forgetting `DI.unregister(TelemetryMiddleware)`** runs both middlewares: every request counts twice in the JSON views, and the two fight over the same metric names. Unregister before `HttpServer` is resolved.
- **Subclassing only to change the prefix or the buckets** has the same problem. Use `telemetry.prefix` and `telemetry.buckets`.
- **The default threshold is 25 ms**, which marks most real API calls as tolerated or frustrated. Set `apdexThresholdMs`.
- **`truncated: true` in `/telemetry/routes`** means new routes are no longer tracked. Raise `maxEntries` or group routes in `routeLabel()`.
- **The JSON views are per process and reset on restart.** Use Prometheus for history, alerts and anything across replicas.
- **A label per tenant or user in `routeLabel()`** creates a series per value, without a cap. Keep the label a fixed vocabulary.

## See also

- [Request statistics](../05-request-statistics.md)
- [HTTP request metrics](../03-http-request-metrics.md)
- [Customizing the request middleware](../04-customizing-the-request-middleware.md)
- [Time code paths with Perf](03-time-code-paths.md)
