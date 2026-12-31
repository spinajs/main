---
"@spinajs/queue": minor
---

`QueueSubscriptions` and `QueueSubscription` hold the subscriptions of a queue connection: which handlers share one consumer, which handler is refused, and which consumers to stop. A transport of your own can use them instead of a map; the page "Transports" shows one.
