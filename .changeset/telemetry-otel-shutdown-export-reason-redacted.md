---
"@spinajs/telemetry-otel": patch
---

The `otel export: the spans still buffered at shutdown were not exported` warning logs a `reason` field through the same helper as the package's other reasons, and the message ends with `(${reason})`: the error's class and message, with the configured endpoint printed in its loggable form and the userinfo of any other `scheme://user:password@host` it quotes as `***@`. Before, the line logged the raw error object under `error`, and for a failed export its message is the HTTP status text the collector, or a proxy in front of it, chose: a status text that quoted a URL with userinfo (the configured endpoint, or a proxy's own) was logged with its credentials, and the response body came along in the error's `data`. A log reader that matched on the `error` field of this line finds `reason`, a string, instead.
