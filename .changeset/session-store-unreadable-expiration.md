---
"@spinajs/authn-session": patch
"@spinajs/session-provider-db": patch
"@spinajs/session-provider-redis": patch
"@spinajs/session-provider-dynamodb": patch
---

`SessionProvider.applyInitialExpiration()` replaces an `Expiration` that is present but not a valid luxon `DateTime` with the epoch, so every store ends such a session in the same way, a store of your own included. `RedisSessionStore` writes the epoch instead of `null`; both read as expired.
