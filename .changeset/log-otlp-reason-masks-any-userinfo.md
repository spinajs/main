---
"@spinajs/log-otlp": patch
---

A failure's message logged by the OTLP target masks the userinfo of any `scheme://user:password@host` it quotes, not only of the configured endpoint. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked.

The redaction helpers now come from `@spinajs/util`; the package no longer carries its own copy.
