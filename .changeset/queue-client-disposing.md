---
'@spinajs/queue': patch
'@spinajs/queue-amqp-transport': patch
'@spinajs/queue-sqs-transport': patch
'@spinajs/queue-stomp-transport': patch
---

`Disposing` is a protected member of `QueueClient` now, so a transport of your own does not need to declare it. A subclass that declares it as something else than a protected or public `boolean` no longer compiles: rename that member.
