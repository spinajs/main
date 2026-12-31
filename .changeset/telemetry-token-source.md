---
"@spinajs/telemetry": major
---

The scrape token `telemetry.auth.token` is read on each request. It keeps working after `Configuration.load()`, and a new value works without a restart. The new class `TelemetryTokenSource`, a `PrincipalSource`, answers `service:telemetry` for the token in `x-metrics-token` or `Authorization: Bearer <token>`, still with `authenticated: false`.

Breaking: `bridgeTelemetryToken()` and `TelemetryServiceTokenBootstrapper` are removed, and `authz.http.services` no longer receives entries named `telemetry`. An entry named `telemetry` that the application configured there no longer switches `telemetry.auth.token` off: both tokens are valid.

Migration: an application with its own `telemetry` entry removes `telemetry.auth.token` when that token must not be accepted. An application that called `bridgeTelemetryToken()` deletes the call and sets `telemetry.auth.token`. An application that unregistered `TelemetryServiceTokenBootstrapper` unregisters `TelemetryTokenSource` in its place.
