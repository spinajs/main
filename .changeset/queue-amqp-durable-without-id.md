---
"@spinajs/queue-amqp-transport": patch
---

A durable topic subscription without a `subscriptionId` is refused before it is stored, so the client can still reconnect after the connection drops. Such a call is now also refused on a topic that already has a subscription without an id; before, it silently joined that non-durable one. Pass a `subscriptionId`, or leave out `durable`.
