---
"@spinajs/queue": patch
"@spinajs/workflow": patch
---

The queue configuration schemas now hold every `queue.*` default and are registered when `@spinajs/queue` is imported; an invalid `queue.routing` value (`maxRetries` included) fails the boot with `InvalidConfiguration` instead of a `consume()` error or a warning, and `OUTBOX_DEFAULTS` and `assertDeliveryRouting` are removed.
