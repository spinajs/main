---
"@spinajs/queue-stomp-transport": patch
---

`resolve()` on a disposed connection rejects instead of connecting. Before, `StompQueueClient.resolve()` after `dispose()` built a new `stompjs` client and connected, so a disposed connection came back to life and, with nothing left to dispose it, kept the process alive with its reconnect loop. It now rejects at once with `UnexpectedServerError("Queue connection <name> is disposed")`, before any client, socket or timer exists.
