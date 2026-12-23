---
"@spinajs/http-socket": patch
---

The `http.socket` schema now holds every default and refuses a bad `idempotency`, `shutdownRetryAfterMs` or a `drainMs` above 2^31-1 at boot with `InvalidConfiguration`, instead of a `RangeError` from `SocketServer`; a key left out takes its default.
