---
"@spinajs/cache-http": minor
---

`CachedResponse` owns the form of a stored reply: `CachedResponse.toStore(outcome, res, scope)` replaces `replyToStore()`, and `CachedResponse.from(value)` replaces `new CachedResponse(replayableReply(value))` and gives `undefined` for a value that may not be sent. `responseCacheNamespace()` is gone; `routeChainName()` of `@spinajs/http` gives the same text. A hit parses the stored body three times instead of five. A value read from a store is sent with the headers a stored reply keeps, and no other.
