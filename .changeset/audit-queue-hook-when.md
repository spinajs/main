---
'@spinajs/audit': patch
---

`QueueAuditHook` is registered with a `when` that accepts only messages whose name `@Audited` has marked, so the queue no longer builds or calls it for other messages. What is recorded does not change. A subclass registered on its own does not inherit the condition; its methods still return early for a message without `@Audited`.
