---
"@spinajs/telemetry-otel": major
---

Breaking: `OtelTracing.withSpan()` is removed. Add `@spinajs/tracing` to your dependencies, so far it came only through this package, and use its `withSpan()`, which takes the attributes in its options:

```ts
// before
await tracing.withSpan('invoice.render', { 'invoice.id': id }, async (span) => render(id));
// after
import { withSpan } from '@spinajs/tracing';
await withSpan('invoice.render', { attributes: { 'invoice.id': id } }, async (span) => render(id));
```

What changes in dashboards:

- The span is active while the function runs, so queries, outgoing calls and inner `withSpan()` calls are its children. Before, they were children of the caller's span, next to it.
- The instrumentation scope is `@spinajs`, not `spinajs`.
- The status after success stays what the function set, else `UNSET`, the OpenTelemetry default; before, `OK` replaced it. A filter on `status = OK` finds these spans by the absence of `ERROR`. A function that sets `ERROR` and returns normally is a failed span now, and alerts on failed spans start to count it.
- The span no longer depends on `otel.enabled`: while the export is off it still gives a trace id to log lines, and an OpenTelemetry SDK of the application, or another processor on the shared provider, receives it.

A subclass that overrode `withSpan()` to make its span active needs no replacement. An override of `tracer()` no longer applies to these spans.
