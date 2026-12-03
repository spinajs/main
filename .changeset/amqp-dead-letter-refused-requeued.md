---
"@spinajs/queue-amqp-transport": patch
---

A dead letter the broker refuses no longer loses the message. `deadLetterRaw()` nacked the delivery without requeue, and the work queues this transport declares have no broker-side dead-letter exchange, so the message was discarded. The delivery is now held for 1 s, 2 s, 4 s … up to 60 s per refusal in a row, then requeued, and its redelivery on the same queue (recognised by its message id) is dead-lettered again without running the handler; another subscription's copy of the same event still runs its handler. A refused dead letter whose delivery does not come back within 60 s of its requeue is forgotten. `deadLetterRaw()` takes the consumed queue as a sixth parameter (default: the channel). New protected members: `requeueLater()`, `later()`, `rememberDeadLetter()`, `pendingDeadLetterKey()`, `deliveryIdOf()`, `PendingDeadLetters`, `RequeueTimers`.
