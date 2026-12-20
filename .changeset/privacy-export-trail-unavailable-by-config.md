---
"@spinajs/audit": minor
"@spinajs/privacy": patch
---

`@spinajs/audit` exports `hasHashSecret()`. The audit part of a subject export tells an unavailable trail from its configuration (`dataSubject` masked, omitted, or hashed without `audit.hashKey.secret`) instead of from any `AuditConfigError`: a trail whose `store` names no registered `AuditStore` now fails the export instead of being listed as unavailable.
