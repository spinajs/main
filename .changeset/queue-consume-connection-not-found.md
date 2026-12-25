---
"@spinajs/queue": major
---

`QueueService.consume()` throws `ConnectionNotFound` when a message is routed to a connection that is not in `queue.connections`, as `emit()` and `stopConsuming()` do. It threw `ServiceNotFound`, and only after it had subscribed on the connections before the unknown one; now `consume()` and `stopConsuming()` check every routed connection first. Migration: where you catch `ServiceNotFound` from `consume()`, catch `ConnectionNotFound` of `@spinajs/exceptions`.
