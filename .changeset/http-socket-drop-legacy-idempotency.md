---
'@spinajs/http-socket': major
---

Breaking: the 3.x socket idempotency store is removed: `IdempotencyStore`, `MemoryIdempotencyStore`, `IdempotencyRecord`, `fromLegacySocketStore` and `ELSEWHERE_RETRY_AFTER_MS` are no longer exported, `http.socket.idempotency.service` names only an `IdempotencyStore` of `@spinajs/idempotency`, and `ISocketIdempotencyClaim` has no `start()` (pass `handlerStarted` to `SocketIdempotency.begin()`) and always carries `scopedKey`. Extend `IdempotencyStore` or `MemoryIdempotencyStore` of `@spinajs/idempotency` instead.
