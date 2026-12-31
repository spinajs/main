---
"@spinajs/queue-amqp-transport": major
---

Breaking for subclasses of `AmqpQueueClient`: `deadLetterRaw(msg, dlq, channel, headers, consumeChannel?)` returns a promise that rejects, with the message unsettled, when the broker refused the dead letter. An override of `deadLetterRaw()` has to return a promise too: make it `async`. Code that calls `deadLetterRaw()` itself handles the rejection, or calls `executeDecision()` with a `dead-letter` decision, which holds the message and requeues it.

Refused retry copies and refused dead letters are kept in one place, the exported class `RefusedCopies`, held by the protected field of the same name. The new protected method `executeCopy()` publishes the copy of a `retry` or `dead-letter` decision and holds the delivery when the broker refuses it. A refused copy is logged with one message for both kinds: `Failed to publish the <action> copy of <message> from <channel>, requeueing it in <delay> ms`; the field `deadLetterChannel` names the queue of a refused dead letter.
