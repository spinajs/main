---
"@spinajs/privacy": patch
---

With `@spinajs/privacy/audit` imported, a retention run forgets the audit and history events of the rows it blanked or deleted, on every trail but `privacy.audit.keep`, and the history refusal of retention lifts. The docs describe it in "Audit trail", section "Retention".
