---
"@spinajs/tenancy-orm": minor
---

`TenantLifecycle.delete(id, { reason, keepExport })` deletes a suspended tenant in resumable steps: data parts, the schema (replaced by a tombstone that refuses every statement, in the transaction of the drop), the rows children first, a second pass over the rows, then the row's domains and settings. A schema that something outside it depends on or that carries another row's mark, and rows that keep coming, stop the deletion with `TenantDeletionStopped`; it never reports `deleted` with something of the tenant left that it can see. `TenantLifecycleEvents` reports every lifecycle operation, and a refused `attempt` stops a deletion before anything is removed. Every lifecycle operation records the modules of its process's data parts and event sink on the tenant, and an export or a deletion refuses to run where one of them is missing.
