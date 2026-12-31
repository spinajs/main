---
'@spinajs/tracing': minor
'@spinajs/telemetry-otel': patch
'@spinajs/tenancy-tracing': patch
---

New service `Tracing` in `@spinajs/tracing`: `ensure()` starts tracing from `tracing.*` and returns its state, `Resource` is the resource of the spans for another exporter. `@spinajs/telemetry-otel` and `@spinajs/tenancy-tracing` use it. It replaces the function `readTracingOptions()`: `ensureTracing(readTracingOptions(configuration))` becomes `DI.resolve(Tracing).ensure()`, once the configuration is resolved.

An application in an isolated child container (`DI.child({ isolateSingletons: true })`) with a `Configuration` of its own starts tracing from its own `tracing.*` and the trace export from its own `otel.*`, also beside an application of the parent container that has them off. An isolated child container that registers no `Configuration` and only inherits the one of its parent gets neither.
