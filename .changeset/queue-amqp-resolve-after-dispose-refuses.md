---
"@spinajs/queue-amqp-transport": patch
---

`resolve()` on a disposed AMQP connection rejects instead of connecting, and a connection that opens after `dispose()` is closed. Before, `AmqpQueueClient.resolve()` after `dispose()` opened a new connection, and a connection still opening when `dispose()` ran (on the first connect or on a reconnect) was wired up, marked connected and never closed. Now `resolve()` after `dispose()` rejects at once with `UnexpectedServerError("Queue connection <name> is disposed")` and opens nothing; a connection that opens after `dispose()` is closed at once, and a pending `resolve()` rejects with `UnexpectedServerError("Queue connection <name> disposed before message could be sent")`. Nothing changes for a client that is not disposed.
