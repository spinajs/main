---
"@spinajs/queue-stomp-transport": minor
---

`dispose()` waits for running handlers. It takes no new message, waits until each handler has ended and its message is acked, or its retry copy or dead letter is published, and then closes the connection. The limit is `queue.connections[].shutdownTimeout`, 10000 ms by default; the messages of handlers that take longer are delivered again. During the wait a handler can still emit on the same connection; another connection that has no running handler is closed by then, so an emit to it fails and costs the job an attempt. Before, the connection closed at once, so the jobs in flight during a deploy could run again.

A handler that ends after the connection is closed settles nothing, and the broker delivers its message again. Before, one that failed in that moment could move its message to the dead-letter queue of the broker.

`dispose()` waits at most `receiptTimeout` for the broker to confirm the disconnect, then closes the socket itself. Before, it waited without a limit when the broker did not answer and heartbeats were off.

A worker that runs jobs resolves the `Orm` before the `QueueService`, so that the database is still there while the last jobs end.

A shutdown can take up to `shutdownTimeout` longer now, and that adds to `http.shutdownTimeout`. When the broker does not confirm the disconnect, `receiptTimeout` comes on top. Keep the sum of the three below the time after which your platform kills the process (by default 10 s for `docker stop`, 30 s for Kubernetes), or lower `shutdownTimeout`. `0` does not wait for handlers.
