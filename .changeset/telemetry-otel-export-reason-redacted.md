---
"@spinajs/telemetry-otel": patch
---

The `otel metrics export to <endpoint> failed (<reason>)` warning logs its reason through the same helper as the package's other reasons: the error's class and message, with the configured endpoint printed in its loggable form and the userinfo of any other `scheme://user:password@host` it quotes as `***@`. The reason now starts with the error's class, as the package's other two reasons do: `OTLPExporterError: Bad Request` where it read `Bad Request`. Before, the reason was the error's message as is, and for a failed export that is the HTTP status text the collector, or a proxy in front of it, chose: a status text that quoted a URL with userinfo (the configured endpoint, or a proxy's own) was logged with its credentials. The exporter's own texts and Node's socket errors carry an address or a host name, never userinfo. This closes the gap, so every reason the package logs goes through one helper.
