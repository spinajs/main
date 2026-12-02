---
"@spinajs/templates-puppeteer": patch
---

An error's message in the renderer's own log lines masks the userinfo of any `scheme://user:password@host` it quotes, not only of the configured endpoint. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked.

The redaction helpers now come from `@spinajs/util`, which the package depends on; it no longer carries its own copy.
