---
"@spinajs/audit-orm": minor
---

The table reader's `verifyEach` verifies the trail's table on its own connection and then on every other connection that holds it, as `listEach` reads them. A connection whose catalog cannot be read fails the walk with `AuditWriteFailed`.
