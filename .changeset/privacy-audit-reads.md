---
"@spinajs/privacy": minor
---

Personal columns are audited reads: with `@spinajs/privacy/audit-orm` imported (optional peer `@spinajs/audit-orm`) and `privacy.audit.reads: true`, every personal model without a read rule of its own gets a query-mode `@AuditReads` rule over its personal columns once `PersonalDataRegistry` resolves.
