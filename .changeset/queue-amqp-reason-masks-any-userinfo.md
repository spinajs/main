---
"@spinajs/queue-amqp-transport": patch
---

An error's message logged by the AMQP transport masks the userinfo of any `scheme://user:password@host` it quotes, not only of the configured broker. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked.

The redaction helpers now come from `@spinajs/util`; the package no longer carries its own copy. A configured `password` an error quotes percent-encoded is now masked too, not only as written.
