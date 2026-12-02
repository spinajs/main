---
"@spinajs/log-source-graphana-loki": patch
---

A failure's message logged by the Loki target masks the userinfo of any `scheme://user:password@host` it quotes, not only of the configured `host`. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked.

The redaction helpers now come from `@spinajs/util`; the package no longer carries its own copy.
