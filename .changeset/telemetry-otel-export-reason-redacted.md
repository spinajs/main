---
"@spinajs/telemetry-otel": patch
---

The `otel metrics export to <endpoint> failed (<reason>)` warning logs its reason through the same helper as the package's other reasons: the error's class and message, with the configured endpoint printed in its loggable form and the userinfo of any other `scheme://user:password@host` it quotes as `***@`. No leak was demonstrated: the exporter's and Node's errors there carry a status text, an address or a host name, never userinfo. This closes the gap, so every reason the package logs goes through one helper.
