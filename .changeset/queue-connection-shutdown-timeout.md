---
"@spinajs/queue": minor
---

New connection key `queue.connections[].shutdownTimeout`: how many milliseconds `dispose()` waits for handlers that are still running before it closes the connection. The default is 10000, as for `http.shutdownTimeout`, and `0` does not wait. It is one of the `QUEUE_CONNECTION_KEYS`; a transport of your own reads it as `this.Options.shutdownTimeout`.
