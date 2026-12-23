---
"@spinajs/telemetry-otel": patch
---

`otel.enabled`, `otel.endpoint` and `otel.longSpan.*` are checked and defaulted by the new `otel` configuration schema: an endpoint that is not an `http:` or `https:` URL, or a long-span bound that is not a whole number of milliseconds, now fails the boot.
