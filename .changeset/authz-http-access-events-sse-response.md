---
"@spinajs/authz-http": major
---

`GET /user/access/events` answers with `SseResponse` of `@spinajs/http`. The events and the cap of streams per principal stay the same.

Breaking: `sseFrame`, `SSE_HEARTBEAT_MS`, `SSE_RETRY_MS`, `AccessEventStream` and, on `SseAccessPushTransport`, `open()`, `closeAll()`, `dispose()` and `heartbeatMs` are removed. In your own route, return `new SseResponse((stream) => transport.add(stream, principal))` from `@spinajs/http`; `closeAllSseStreams()` closes every open stream.

A client sees two differences: the stream no longer starts with `retry: 5000`, so `EventSource` reconnects after the browser's own delay, and the heartbeat comment is `: ping`, every 15 seconds instead of 25. The streams close when the HTTP server stops; disposing the container without stopping the server leaves them open.
