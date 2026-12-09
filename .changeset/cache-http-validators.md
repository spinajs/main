---
"@spinajs/cache-http": minor
---

`@ResponseCache({ store: 'validator', tags })` keeps only the `ETag` of the reply (the hash of its bytes that Express sends, or the route's own) under the route's tags and the tags its action reports on `req.storage.responseReads`, and answers a matching `If-None-Match` with 304 before the action runs while none of those tags was invalidated. A route with a middleware that shapes the reply per caller (`static PerPrincipalReply = true`, the field filter of `@Access(…, { fields: 'filter' })`) is never answered before the action. No `ETag` a client sees changes. `ResponseReads.record()` waits for the store at most `cache.http.timeout`.
