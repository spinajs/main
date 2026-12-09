---
"@spinajs/queue-amqp-transport": patch
---

A delivery whose retry copy the broker refuses is held before it is requeued: 1 s, 2 s, 4 s … up to 60 s for each refused copy in a row, counted per queue and message id and reset once a copy is accepted. Before, it was requeued at once, so a broker that kept refusing publishes made the handler run in a tight loop. New protected members: `refusedRetryHold()`, `forgetRefusedRetry()`, `RefusedRetries`.
