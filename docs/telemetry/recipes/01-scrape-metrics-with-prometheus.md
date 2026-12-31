# Scrape your app with Prometheus

Load `@spinajs/telemetry`, set one scrape token, and point Prometheus at `GET /metrics`. You get request rates, latency histograms, perf spans, process metrics and the series other SpinaJS packages publish, without writing a line of instrumentation.

## When to use

- A new service should show up in Prometheus and Grafana.
- You need request counts and latency per route, but do not want to time handlers yourself.
- The metrics endpoint must not be public, and the scraper can send only a header.

## What you need

- Packages: `@spinajs/telemetry`, `@spinajs/http`, and `@spinajs/authz-rbac` for the shipped role (or another authz model that grants `service:telemetry` the permission `telemetry:read`).
- A secret for the scraper, here the environment variable `METRICS_TOKEN`.
- Background: [Setup and configuration](../01-setup-and-configuration.md), [Scrape token](../12-scrape-token.md).

## Steps

1. Import the package barrel once, in your app entry. The import registers the request middleware, the perf sinks, the bootstrappers and the access policies. The package config adds its controllers directory, so `/metrics` and `/telemetry/*` mount with no code.

```ts sample
import '@spinajs/telemetry';
```

2. Set the scrape token from the environment. At bootstrap it becomes the service principal `service:telemetry`, which the shipped RBAC role `telemetry` lets read every telemetry data endpoint.

```ts sample
// src/config/telemetry.ts
export default {
  telemetry: {
    auth: { token: process.env.METRICS_TOKEN ?? '' },
    health: { version: process.env.APP_VERSION },
  },
};
```

3. Check the endpoint by hand. The token works in `x-metrics-token` and as `Authorization: Bearer <token>`.

```bash
curl -H "x-metrics-token: $METRICS_TOKEN" http://localhost:8080/metrics
```

```text
# HELP http_requests_total Total number of HTTP requests
# TYPE http_requests_total counter
http_requests_total{method="GET",route="/orders/:id",status="200"} 42
# HELP http_request_duration_ms HTTP request duration in milliseconds
# TYPE http_request_duration_ms histogram
http_request_duration_ms_bucket{le="25",method="GET",route="/orders/:id",status="200"} 39
...
```

4. Add the scrape job. Stock Prometheus sends the token as a Bearer header, which the package accepts as is.

```yaml
scrape_configs:
  - job_name: billing-api
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/metrics-token
    static_configs:
      - targets: ['billing-api:8080']
```

5. Query it. Request rate and 95th percentile latency per route:

```promql
sum by (route) (rate(http_requests_total[5m]))
histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_ms_bucket[5m])))
```

## How it works

- `TelemetryMiddleware` times every request and records `http_requests_total`, `http_request_duration_ms` and `http_requests_in_flight`, labelled by `method`, the mounted route pattern (never the raw path) and `status`. See [HTTP request metrics](../03-http-request-metrics.md).
- All series live on one private prom-client registry, the `Metrics` singleton from `@spinajs/telemetry-common`. `TelemetryBootstrapper` adds the `process_*` and `nodejs_*` defaults; `PromMetricSink` adds `perf_*`; `@spinajs/orm` and `@spinajs/http-socket` add `orm_*` and `socket_*`. See [Prometheus registry](../02-prometheus-registry.md#metrics-reference).
- `TelemetryServiceTokenBootstrapper` appends two entries named `telemetry` to `authz.http.services`, one per header. The service principal source of `@spinajs/authz-http` turns a matching header into `service:telemetry`, and the package config maps that principal to the role `telemetry`.
- Each endpoint is guarded by its slot in `telemetry.auth.policies`. The default `'AccessPolicy'` checks `telemetry:read`: no principal answers 401, a principal without the permission 403. See [Endpoint access](../10-endpoint-access.md).

## Variations

- **Rotate the token without downtime.** Define the `telemetry` service yourself with a list of tokens; the bridge then leaves `telemetry.auth.token` alone and logs one line. Set `authenticated: false` as the bridge does, or the token passes every `IsAuthenticated` route of the app.

```ts sample
export default {
  authz: {
    http: {
      services: [
        { name: 'telemetry', header: 'x-metrics-token', token: [process.env.METRICS_TOKEN_NEW ?? '', process.env.METRICS_TOKEN_OLD ?? ''], authenticated: false },
        { name: 'telemetry', header: 'authorization', token: [`Bearer ${process.env.METRICS_TOKEN_NEW ?? ''}`, `Bearer ${process.env.METRICS_TOKEN_OLD ?? ''}`], authenticated: false },
      ],
    },
  },
};
```

- **Another prefix or other buckets.** `telemetry.prefix: 'api'` renames the series to `api_requests_total` and so on; `telemetry.buckets` replaces the histogram edges. Put an edge at your latency target, eg. `[25, 50, 100, 200, 400, 1000, 2500]` for a 200 ms SLO.
- **No process metrics.** `telemetry.collectDefaultMetrics: false`, eg. in a test that compares the rendered text.
- **A plain express app.** `metricsHandler(metrics)` and `statsHandler(store)` return `(req, res)` handlers for apps that do not use the SpinaJS controllers; see [Endpoints and OpenAPI](../09-endpoints-and-openapi.md).
- **Traces as well.** Span export over OTLP is a separate package, [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md).

## Pitfalls

- **Without `import '@spinajs/telemetry'` the token grants nothing.** The controllers still mount through the directory scan, but the bootstrappers and the request middleware register too late: the scraper gets 401, and the `process_*` and `http_*` series are missing.
- **401 and 403 mean different things.** 401: the header is missing or the token does not match. 403: the token matched, but nothing grants `service:telemetry` the permission, usually because `@spinajs/authz-rbac` is not loaded or `authz.rbac.stores.roles` leaves out the config role store.
- **The token is read once, at bootstrap.** A new value needs a restart.
- **`service:telemetry` is not authenticated.** A route that asks for a signed-in principal answers 401 to the scraper. Its permissions are checked by the telemetry slots and by an `@Access` route with `@AllowAnonymous`; a `HasPrincipal` route lets it in, as it lets in an anonymous caller. Give an explicit `authz.http.services` entry named `telemetry` `authenticated: false` to keep it that way, and grant the principal telemetry permissions only.
- **With the token middleware of `@spinajs/authn-http` loaded, a Bearer scrape also costs a token lookup and a warning.** Send `x-metrics-token` when the scraper can set headers.
- **The numbers are per process.** Scrape every replica; Prometheus sums them.

## See also

- [Scrape token](../12-scrape-token.md)
- [Endpoint access](../10-endpoint-access.md)
- [Publish your own business metrics](02-publish-business-metrics.md)
- [Control who reads telemetry](06-control-access.md)
