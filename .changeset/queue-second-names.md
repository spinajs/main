---
"@spinajs/queue": patch
---

`OutboxWriter.enlist()` and `MemoryQueueClient.Emitted` are removed before their first release. Use `enlistOn()`, which returns the outbox target or `undefined`, and `published`.
