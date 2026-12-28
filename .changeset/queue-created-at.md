---
"@spinajs/queue": patch
---

`CreatedAt` of a consumed message is a luxon `DateTime` on every transport. With `AmqpQueueClient` and `MemoryQueueClient` the handler got an ISO string.
