---
"@spinajs/queue": patch
"@spinajs/queue-sqs-transport": major
---

The subscriptions of `SqsQueueClient` are kept by `QueueSubscriptions` of `@spinajs/queue`, as on AMQP. Of two `subscribe()` calls with different handlers that run at the same time on a FIFO queue in `transport` retry mode, the second is refused with `InvalidArgument`; before, both resolved and the second handler never ran. In that mode the redrive policy is read before a second handler is refused.

The error of a refused second handler names the message class or channel that already has one, on AMQP too. On SQS the rest of its text is now the one of `@spinajs/queue`.

Handlers are told apart by their message class, not by its name, so two classes with one name can share a queue. When an override of `handleMessage()` waits before it calls `super` and the last handler is unsubscribed meanwhile, the message stays in the queue; before, it was deleted without being handled.

**Breaking for subclasses:** `ISqsSubscriptionDescriptor` is replaced by the exported class `SqsSubscription`, the type of the `desc` argument of `pollLoop()`, `handleMessage()`, `stop()` and the failure hooks. `desc.url` is now `desc.channel`, `desc.callback(message)` is `desc.run(message)`, and `handlers` is keyed by message class or URL. `Subscriptions` is a `QueueSubscriptions<SqsSubscription>`, not a `Map`: use `all()` in place of `values()`.
