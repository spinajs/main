---
"@spinajs/queue": minor
"@spinajs/tenancy": minor
---

`deleteOutboxMessages(match)` drops outbox rows by their message; `QueueMessageHook.beforeRelay(message)` lets a hook keep the outbox relay from sending a stored message (the row is dropped). `@spinajs/tenancy/queue` registers `TenantOutboxPart`, so a tenant's deletion drops the tenant's outbox rows instead of sending them, and `TenantQueueHook` keeps the relay from sending a row of a deleting or deleted tenant written after that.
