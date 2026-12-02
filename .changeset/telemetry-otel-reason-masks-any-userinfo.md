---
"@spinajs/telemetry-otel": patch
---

The `<reason>` of `otel export not started` and `otel metrics export not started` masks the userinfo of any `scheme://user:password@host` the exporter's message quotes, not only of the configured endpoint: it shows `scheme://***@host`. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked. The package's copy of `loggable-endpoint.ts` is the one the other packages carry again.
