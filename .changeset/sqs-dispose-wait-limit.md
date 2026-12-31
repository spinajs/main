---
"@spinajs/queue-sqs-transport": major
---

**Breaking:** `dispose()` waits for running handlers at most `queue.connections[].shutdownTimeout`, 10000 ms by default. Before, it waited without a limit, so a handler that did not end kept the process from stopping. After the limit it logs a warning and closes; a message whose handler has not ended when the process exits is delivered again after its visibility timeout. Set a higher limit when your jobs take longer than 10 s, or `0` to not wait. It adds up with `http.shutdownTimeout`: keep the sum below the time after which your platform kills the process.

A second `dispose()` returns the promise of the first. For subclasses: `Loops` is a `TaskTracker` of `@spinajs/util`, not a `Set`. A poll loop starts on a later turn of the event loop, not inside `subscribe()`.
