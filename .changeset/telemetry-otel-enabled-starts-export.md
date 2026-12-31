---
"@spinajs/telemetry-otel": major
---

Breaking: `otel.enabled: true` starts the trace export once the configuration is resolved, in an application that runs its bootstrappers (`OtelTracingBootstrapper`). Until now it had no effect until the application resolved `OtelTracing` or `LongSpanRegistry`.

Migration: an application that has `otel.enabled: true` and resolves neither service exports its spans from now on, to the endpoint of `otel.endpoint` or of the `OTEL_EXPORTER_OTLP_*` variables; it sets `otel.enabled: false` to keep the export off. `await DI.resolve(OtelTracing)` in an entry point that runs the bootstrappers can go. A subclass registered for `OtelTracing` is imported before the bootstrappers run.
