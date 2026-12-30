---
"@spinajs/queue-amqp-transport": patch
---

`unsubscribe()` and `QueueService.stopConsuming()` no longer lose the messages that the broker delivers before it has confirmed the cancel: up to `prefetch` of them were acked without a handler on a busy queue, and now go back to the queue. A consumer that was just starting, on `subscribe()` or after a reconnect, is cancelled once it has started; before, it stayed on the broker and acked every message without a handler. A second consumer of the same subscription, which `subscribe()` during a reconnect can leave behind, is cancelled when it gets its first message. With `removeDurable` its queue is deleted too.
