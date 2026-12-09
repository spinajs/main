---
'@spinajs/audit': patch
---

`QueueAuditHook` is registered with a `when` that accepts the names of the classes `@Audited` has marked and of their ancestor classes, so the queue no longer builds or calls it for other messages. The hook still decides by the message's class first, so a marked class registered in DI in place of a consumed job or event class it extends is recorded as before. No longer recorded, unless the consumed class itself carries `@Audited`: a DI replacement that does not extend the consumed class, and a message whose `Name` was set to another class's name after it was built. A subclass of `QueueAuditHook` registered on its own does not inherit the condition; its methods still return early for a message without `@Audited`.
