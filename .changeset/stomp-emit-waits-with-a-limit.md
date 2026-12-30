---
"@spinajs/queue-stomp-transport": major
---

An `emit()` on a STOMP connection whose broker is away no longer waits for ever. It waits `options.emitReconnectTimeout` (default 60 seconds) for each attempt and rejects when `options.emitRetries` run out, after about four minutes with the defaults. `emitReconnectTimeout: 0` waits without a limit.

What an application notices:

- An `emit()` that nobody awaits becomes an unhandled rejection after that time. Await it, or handle its rejection.
- With `reconnectDelay: 0`, `emit()` and `whenReady()` reject after a drop, where they stayed pending.
- `dispose()` ends the retries of a waiting `emit()` at once, with the error `Queue connection <name> is disposed`. An `emit()` after `dispose()` is always refused, with `Cannot emit message, queue connection <name> is disposing`.
- Publish retries start at `options.emitRetryDelay` (new, default 200 ms). Before, they used `retryDelay` when it was set. Set `emitRetryDelay` to keep a slower retry; `retryDelay` is the delay of job retries only.
- With the outbox, the longest `emit()` has to stay below `queue.outbox.maxPublishMs`. The defaults do not fit (about four minutes against 10 seconds); `emitRetries: 1`, `emitReconnectTimeout: 2000` and `receiptTimeout: 2000` do.
- A message that cannot be written as JSON rejects its `emit()` at once, also while the broker is away.

For subclass authors: `PendingEmits`, `flushPendingEmits()`, `ReadyWaiters` and `flushReadyWaiters()` are gone. `Loop`, a `ConnectionLoop` of `@spinajs/queue`, has `whenReady()` and `Signal`. Work to do on a reconnect goes into `onConnected()`. After your own `Client.deactivate()`, `whenReady()` rejects at once and `emit()` once its retries run out, until the client is active again; before, both waited. `publishMessage()` runs at the time of the `emit()`, also while the broker is away.
