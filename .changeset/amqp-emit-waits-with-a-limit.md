---
"@spinajs/queue-amqp-transport": major
---

An `emit()` on an AMQP connection whose broker is away no longer waits for ever. It waits `options.emitReconnectTimeout` (new, default 60 seconds) for each attempt and rejects when `options.emitRetries` run out, after about four minutes with the defaults. `emitReconnectTimeout: 0` waits without a limit.

What an application notices:

- An `emit()` that nobody awaits becomes an unhandled rejection after that time. Await it, or handle its rejection.
- A message that was on its way when the connection dropped is sent again after the reconnect. Before, its retries ran out while the client was still disconnected.
- The wait between reconnect attempts grows from `reconnectDelay` up to `options.maxReconnectDelay` (new, default 60 seconds) and varies at random, so that many apps do not return to one broker together. Before, it was always `reconnectDelay`. A failed attempt is logged as a warning, no longer as an error.
- Publish retries start at `options.emitRetryDelay` (new, default 200 ms). Before, they used `retryDelay` when it was set. Set `emitRetryDelay` to keep a slower retry.
- `receiptTimeout` counts from the publish and does not include the wait for a connection. A publish without a confirm rejects with `UnexpectedServerError` (`No confirm from the broker for a message on <channel> within <receiptTimeout> ms`), where it was `TimeoutRejectedException` (`Operation timed out after ...`).
- `dispose()` ends the retries of a waiting `emit()`.
- `IsConnected` is `true` only after the consumers are restarted.

For subclass authors: `PendingEmits`, `flushPendingEmits()`, `scheduleReconnect()`, `ReconnectTimer`, `Resolving`, `Connecting` and `HasConnected` are gone. `Loop`, a `ConnectionLoop` of `@spinajs/queue`, has `whenReady()` and `Signal`; `buildReconnectPipeline()` holds the reconnect policy. The timeout for one publish moved from `buildEmitPipeline()` to `publishWhenConnected()`, so a timeout in a pipeline of your own now also covers the wait for a connection.
