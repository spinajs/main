---
"@spinajs/audit-orm": patch
---

`routedConnections()` reads `queue.default` and `queue.routing` as typed by the queue configuration schema instead of checking their types itself.
