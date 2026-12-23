---
"@spinajs/audit-workflow": patch
---

`audit.workflow` takes the defaults of `events`, `kinds`, `workflows` and `exclude` from the schema, and `workflowAuditRules()` takes the typed `AuditWorkflowConfig` section; an unset section still records nothing.
