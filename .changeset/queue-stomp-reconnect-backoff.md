---
"@spinajs/queue-stomp-transport": minor
---

`StompQueueClient` reconnects with exponential backoff and jitter instead of a fixed delay. After a dropped connection the first attempt starts at once, unless the connection had lived less than `reconnectDelay`: then the loop waits one backoff first, so a broker that accepts the connection and drops it at once is not redialled at network speed. Every failed attempt waits `reconnectDelay * 2^(n-1)` ±50 % before the next, at most `options.maxReconnectDelay` (new, default `60000`, or `reconnectDelay` when larger). Replicas no longer come back in lockstep after a broker restart, and a broker that stays down is polled less often. Each failed attempt is logged at `warn` with its reason and the next delay.

The loop runs on the `@spinajs/util` retry pipeline; stompjs gets `reconnectDelay: 0` and the transport restarts the client for every attempt. `reconnectDelay: 0` still turns reconnect off. `dispose()` ends the loop at any point, also while it waits between attempts. The first connect at boot rejects `resolve()` with the same errors as before; a first socket that closes with no error is still dialled again, now on the same backoff, and with `reconnectDelay: 0` it rejects `resolve()` instead of leaving it pending.

For subclasses that call `Client.deactivate()` themselves: during the boot it rejects `resolve()` with "Queue connection <name> was deactivated before it connected"; during a reconnect attempt it still stops the connection for good; between two attempts it is not seen and the next attempt starts, so use `dispose()`. A `resolve()` after the loop has ended returns the first outcome and builds no new client. An `options.onChangeState` is still called, with the stompjs client that changed state as `this`.

For subclass authors: the protected `FirstConnect` is gone; `Attempt` settles the connect in flight (the boot or one reconnect attempt). New protected members: `Attempt`, `Lifetime`, `connectOnce()`, `reconnect()` and `deactivateClient()`. A subclass member with one of these names now overrides the transport's own: rename it.
