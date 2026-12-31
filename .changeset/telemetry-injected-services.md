---
"@spinajs/telemetry": patch
---

`TelemetryMiddleware`, `PromMetricSink`, `TelemetryStore` and `TelemetryBootstrapper` take `Metrics` and the configuration from the container that built them, so an application in a child container with its own singletons (`isolateSingletons`) counts its requests in its own registry and follows its own `telemetry.*` keys.

`telemetry.http.enabled` is read once, when `HttpServer` mounts the middleware, as in 3.x. `Configuration.set()` at run time no longer switches it. A test that builds `TelemetryMiddleware` or `PromMetricSink` with `new` resolves it from the container instead.
