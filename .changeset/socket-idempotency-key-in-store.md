---
"@spinajs/http-socket": minor
---

Idempotent socket commands put the scoped idempotency key on the call store as `IdempotencyKey` while the command of a claimed key runs: the SHA-256 hex the idempotency store keeps, never the client's key. The claim carries it as `ISocketIdempotencyClaim.scopedKey`. A replay, a join and a store of the deprecated 3.x contract (whose key holds the client's text) leave it unset.
