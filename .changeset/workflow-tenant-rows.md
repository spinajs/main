---
"@spinajs/workflow": minor
"@spinajs/tenancy": minor
---

`WorkflowTenantRows.purge(tenant)` deletes a tenant's workflow instances with their steps and events; `@spinajs/tenancy/workflow` registers `TenantWorkflowPart`, so a tenant's deletion removes them.
