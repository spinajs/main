---
"@spinajs/queue-amqp-transport": major
---

`subscribe()` throws `InvalidArgument` when a different handler is already registered for the same message class or channel under the same subscription key, instead of skipping it with the warning `Channel … already subscribed !`, which left the second handler silently unused. The same callback again is a no-op; two message classes routed to one channel still share one consumer; a reconnect replays the subscriptions without the check. Migration: call both handlers from one `consume()` handler, or, on a topic, give each its own `subscriptionId` (see `docs/upgrading/4.0.md`).
