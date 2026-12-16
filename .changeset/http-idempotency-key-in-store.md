---
"@spinajs/http": minor
---

`@Idempotent` routes put the scoped idempotency key on `req.storage.IdempotencyKey` while the route of a claimed key runs: the SHA-256 hex the idempotency store keeps (`IdempotencyService.scopedKey()`), never the client's header. A replay leaves it unset.
