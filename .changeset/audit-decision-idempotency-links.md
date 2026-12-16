---
"@spinajs/audit": minor
---

Audit events now carry the decision id of the request's `@Access` check and the scoped idempotency key of an `@Idempotent` route or socket command, read from the request store (`AuthzDecision`, `IdempotencyKey`) by `AmbientAuditContext`.
