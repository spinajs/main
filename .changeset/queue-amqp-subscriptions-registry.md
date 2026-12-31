---
"@spinajs/queue-amqp-transport": major
---

A `subscribe()` whose consumer cannot be started leaves nothing behind. Before, a queue the broker refused stayed stored, every reconnect failed on it, and repeating the `subscribe()` threw "already has a handler". Now the call rejects, the subscriptions that had started reconnect as usual, and it can be repeated. The same holds when the connection drops during the start, or when the broker refuses another queue at that moment, which closes the shared channel: a rejected `subscribe()` is never started later, so repeat it. A second message class that joins a consumer while it starts is rejected with it instead of being told that it is subscribed.

`subscribe()` without a connection resolves and the consumer starts with the next connect, as on STOMP; before, it rejected and the consumer started later all the same. An application that repeated the call for that reason can drop the repeat. After `dispose()` it rejects.

`subscribe()` while a reconnect starts the consumers no longer gives a queue two of them. The consumers of one `subscribe()` and of a reconnect are started together, not one after another. A message that arrives after `unsubscribe('<channel>')` goes back to the queue, as it does for a message class.

For subclasses of `AmqpQueueClient`: `Subscriptions` is a `QueueSubscriptions<AmqpSubscription>`, not a `Map` (`all()` in place of `values()`). The subscription passed to `startConsumer()` and the failure hooks is the exported class `AmqpSubscription`: its `callback` is now `run()`, and `handlers` is a `Map` keyed by message class or channel.
