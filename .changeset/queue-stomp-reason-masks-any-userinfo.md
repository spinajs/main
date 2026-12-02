---
"@spinajs/queue-stomp-transport": patch
---

An error's message logged or rejected by the STOMP transport masks the userinfo of any `scheme://user:password@host` it quotes, not only of the configured broker. A `user:password@host` without a scheme, or a password with an unencoded `/`, `?` or `#`, is not recognised as userinfo and is not masked.
