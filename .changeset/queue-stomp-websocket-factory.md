---
"@spinajs/queue-stomp-transport": minor
---

STOMP connections open their websockets through a factory function registered in DI under the new `STOMP_WEBSOCKET` token (default `createStompWebSocket`). Register your own with `DI.register(fn).asToken(STOMP_WEBSOCKET)` to change how sockets are opened (TLS options, a proxy agent) without subclassing `StompQueueClient`. `options.webSocketFactory` and a `createWebSocket()` override still take precedence for their connection. Socket failures behave as before.
