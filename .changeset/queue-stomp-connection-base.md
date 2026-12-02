---
"@spinajs/queue-stomp-transport": minor
---

The package now exports `StompConnection`, the abstract base class of `StompQueueClient` that owns the stompjs client lifecycle (boot, connect timeout, credentials, errors, readiness, dispose), and `IStompTransportOptions`, the shape of a connection's `options`. `StompQueueClient` gains three protected methods that `StompConnection` calls: `readTransportOptions()`, `onConnected()` and `onDisposing()`. A subclass that already has a member with one of these names now overrides the transport's own: rename it, or call `super`. No behaviour change otherwise.
