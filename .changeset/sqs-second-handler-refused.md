---
"@spinajs/queue-sqs-transport": major
---

`subscribe()` throws `InvalidArgument` when a different handler is already registered for the same message class or queue URL, instead of skipping it with the warning `SQS queue … already subscribed !`, which left the second handler silently unused. The same callback again is a no-op; two message classes routed to one queue still share one poll loop. Migration: call both handlers from one `consume()` handler (see `docs/upgrading/4.0.md`).
