---
"@spinajs/queue-amqp-transport": minor
---

`dispose()` waits for running handlers. It cancels the consumers, waits until each handler has ended and its message is acked, or its retry copy or dead letter is published, and then closes the connection. The limit is `queue.connections[].shutdownTimeout`, 10000 ms by default; the messages of handlers that take longer are delivered again, as before. During the wait a handler can still emit on the same connection; another connection that has no running handler is closed by then, so an emit to it fails and costs the job an attempt. Before, the connection closed at once, so the jobs in flight during a deploy could run again.

A worker that runs jobs resolves the `Orm` before the `QueueService`, so that the database is still there while the last jobs end.

A shutdown can take up to `shutdownTimeout` longer now, and that adds to `http.shutdownTimeout`. Keep the sum below the time after which your platform kills the process (by default 10 s for `docker stop`, 30 s for Kubernetes), or lower `shutdownTimeout`. `0` keeps the old behaviour.
