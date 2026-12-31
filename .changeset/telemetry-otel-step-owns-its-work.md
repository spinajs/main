---
"@spinajs/telemetry-otel": patch
---

`LongSpanRegistry.childSpan()` makes its span active while the function runs. Queries, outgoing calls and other spans started in it are children of the step; until now they were children of the caller's span, usually the request. Log lines written there and the `traceparent` of outgoing calls carry the trace id of the step. While `otel.enabled` is `false` nothing changes.
