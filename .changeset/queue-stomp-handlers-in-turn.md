---
"@spinajs/queue-stomp-transport": major
---

Several handlers on one STOMP subscription run one after another, as on AMQP and SQS, so a message is no longer retried while one of its handlers is still running. When a handler fails, the ones after it no longer run for that delivery, and a retry starts again with the first. A handler after one that fails on every attempt never runs; 3.x started every handler even when one failed. Migration: this affects two handlers on one subscription that act on the same message, for example one on the channel name and one on a message class. If each must run whatever the other does, give each its own `subscriptionId` on a topic, or on a queue call both from one handler that deals with their errors.
