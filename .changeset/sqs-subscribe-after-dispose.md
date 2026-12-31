---
'@spinajs/queue': patch
'@spinajs/queue-amqp-transport': patch
'@spinajs/queue-sqs-transport': patch
'@spinajs/queue-stomp-transport': patch
---

`subscribe()` on a disposed `SqsQueueClient` rejects with `UnexpectedServerError`, also when `dispose()` started while it was still checking the redrive policy of a FIFO queue. It used to start a poll loop that nothing stopped, which kept the process alive. A disposed client stays disposed: calling its `resolve()` again no longer makes `subscribe()` work.

`Disposing` is a protected member of `QueueClient` now, so a transport of your own does not need to declare it. A subclass that declares it as something else than a protected or public `boolean` no longer compiles: rename that member.
