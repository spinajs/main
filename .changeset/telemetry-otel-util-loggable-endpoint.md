---
"@spinajs/telemetry-otel": patch
---

The endpoint redaction helpers (`loggableEndpoint`, `loggableReason`) now come from `@spinajs/util`, which the package depends on; the log lines are unchanged.
