# HTTP request metrics

`TelemetryMiddleware` times every HTTP request and records a counter, a duration histogram and an in-flight gauge on the `Metrics` registry. It also feeds `TelemetryStore`, which backs the JSON statistics endpoints. It runs with no code once the package is imported.

## How it works

1. `HttpServer` resolves the `ServerMiddleware` list, which contains `TelemetryMiddleware` (`Order = 2`, next to `RequestId` and `AccessLog`).
2. For each request, `onBefore(ctx)`:
   1. calls `ensureMetrics()`. The first call defines `<prefix>_requests_total`, `<prefix>_request_duration_ms` and `<prefix>_requests_in_flight`;
   2. increments the in-flight gauge;
   3. stores `process.hrtime.bigint()` in `req.storage.telemetry.startedAt`. It is no field of the request's log lines. A step that throws is logged, and the request goes on unmeasured.
3. Once the response finished, or the client went away, `onFinish(ctx)` runs for a request `onBefore` started:
   1. decrements the in-flight gauge;
   2. with `ctx.aborted` (the client went away) it stops: nothing else is recorded, because no response was sent;
   3. else calls `record(ctx)`.
4. `record(ctx)`:
   1. computes the duration in ms from the stored start;
   2. reads the label set: `method`, `route` from `routeLabel(ctx)`, `status` from `res.statusCode`;
   3. observes the histogram and increments the counter;
   4. calls `TelemetryStore.record(method, route, status, durationMs)`; see [Request statistics](05-request-statistics.md).

### Series

| Series | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `<prefix>_requests_total` | counter | `method`, `route`, `status` | Responses sent |
| `<prefix>_request_duration_ms` | histogram | `method`, `route`, `status` | Time from `onBefore` to the end of the response, in ms |
| `<prefix>_requests_in_flight` | gauge | none | Requests started and not yet finished or aborted |

### Route label

`routeLabel(ctx)` returns, in order:

1. the mounted path of the matched route (`/orders/:id`), from `ctx.path` (`http:GET /orders/:id`);
2. `req.route.path`, the path pattern Express matched, for a route mounted outside the controllers;
3. `'<unmatched>'` (`UNMATCHED_ROUTE`) when no route matched. The raw path is never a label.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `telemetry.http.enabled` | `boolean` | `true` | `true`, `false` | `false`: the middleware is not mounted, so the three series are never defined and the request statistics stay empty |
| `telemetry.prefix` | `string` | `'http'` | a Prometheus name prefix: `^[a-zA-Z_:][a-zA-Z0-9_:]*$` | Prefix of the three series |
| `telemetry.buckets` | `number[]` | `[5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]` | ascending ms values | Histogram buckets |

`DEFAULT_PREFIX` is `'http'`.

```ts
export default {
  telemetry: {
    prefix: 'api', // api_requests_total, api_request_duration_ms, api_requests_in_flight
    buckets: [5, 25, 100, 500, 2500],
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Request middleware | `ServerMiddleware` list, registered by `@Injectable(ServerMiddleware)` at import; singleton; the list is read once, when `HttpServer` resolves | `TelemetryMiddleware` | your subclass | Override `routeLabel()`, `record()` or `ensureMetrics()`; register the subclass and `DI.unregister(TelemetryMiddleware)`. See [Customizing the request middleware](04-customizing-the-request-middleware.md) |
| Statistics store | `TelemetryStore`, `@Singleton()`, injected with `@Autoinject(TelemetryStore)` | `TelemetryStore` | your subclass | See [Request statistics](05-request-statistics.md) |

## Important behaviour

- `telemetry.http.enabled` is read once, in `isEnabled()`, when `HttpServer` mounts the middleware; `Configuration.set()` at run time no longer switches it. A subclass follows it too. With `false` the `/telemetry/stats`, `timeline` and `routes` endpoints still answer, with zero counts; turn them off with `telemetry.endpoints.<endpoint>.enabled`.
- The label set is read in `onFinish`, not in `onBefore`: a server middleware learns the matched route only once routing ran, and handlers may change the status.
- Every step is inside `try`/`catch`. A failing metric or store logs a `warn` on the `telemetry` logger and never breaks the request.
- The gauge is balanced exactly once per request, finished or aborted (`onFinish` runs once).
- Every request no route matched shares the `route="<unmatched>"` series: a 404 scan, a file served by a static middleware, a request a server middleware answered before routing. A caller cannot create series by inventing paths.
- The unit is milliseconds. A dashboard built for the retired `@spinajs/metrics` package (other series names, seconds) shows nothing, or values 1000 times too large.

## Best practices

- Change the prefix and the buckets through configuration; a subclass for that registers a second middleware.
- Query percentiles from the histogram: `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_ms_bucket[5m])))`.
- Set buckets around your latency target: a 200 ms SLO needs bucket edges near 200.

## Patterns and antipatterns

```ts
// Don't: subclass with @Injectable(ServerMiddleware) only to change the prefix.
// Both middlewares run: http_* and api_* series, and doubled /telemetry/stats counts.
@Injectable(ServerMiddleware)
class ApiTelemetry extends TelemetryMiddleware {
  protected Prefix = 'api';
}

// Do
export default { telemetry: { prefix: 'api' } };
```

## Examples

### Alert on the error ratio of one route

```promql
sum(rate(http_requests_total{route="/orders/:id", status=~"5.."}[5m]))
  / sum(rate(http_requests_total{route="/orders/:id"}[5m])) > 0.05
```

### Count requests in a test without the HTTP endpoint

```ts sample
import { DI } from '@spinajs/di';
import { Metrics } from '@spinajs/telemetry';

export async function servedCount(route: string): Promise<number> {
  const text = await DI.resolve(Metrics).render();

  return text
    .split('\n')
    .filter((line) => line.startsWith('http_requests_total{') && line.includes(`route="${route}"`))
    .reduce((sum, line) => sum + Number(line.split(' ').pop()), 0);
}
```

## Related

- [Customizing the request middleware](04-customizing-the-request-middleware.md): subclassing and replacing it.
- [Request statistics](05-request-statistics.md): what `TelemetryStore.record()` does with each response.
- [`@spinajs/http` server middlewares](../http/15-server-middlewares.md): the `ServerMiddleware` list and `Order`.
