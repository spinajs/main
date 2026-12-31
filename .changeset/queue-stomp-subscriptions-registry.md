---
"@spinajs/queue-stomp-transport": major
---

The subscriptions of `StompQueueClient` are kept by `QueueSubscriptions` of `@spinajs/queue`, as on AMQP and SQS.

- `subscribe()` after `dispose()` rejects with `Queue connection <name> is disposed`. Before, it resolved and the handler never ran.
- When `subscribe()` fails while it starts a channel, for example in an overridden `applySubscription()`, it keeps none of its channels. Before, the next reconnect started them all the same.
- The error of a refused second handler names the message class or channel that already has one.

**Breaking for subclasses:** the `desc` argument of the protected hooks is the exported class `StompQueueSubscription`. `desc.callback(message)` is `desc.run(message)`, and `desc.queue` is `this.consumerQueueOf(desc.channel, desc.subscriptionId)`. `Subscriptions` is a `QueueSubscriptions<StompQueueSubscription>`, not a `Map`: use `all()` in place of `values()`.
