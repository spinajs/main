---
"@spinajs/authn-session": patch
"@spinajs/session-provider-db": patch
"@spinajs/session-provider-dynamodb": patch
"@spinajs/session-provider-redis": patch
---

`SessionProvider.applyInitialExpiration()` leaves a session that has an `Expiration` as it is, so `save` of a store calls it without a check of its own. A store that makes the check itself works as before.
