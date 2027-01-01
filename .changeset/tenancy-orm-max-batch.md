---
"@spinajs/tenancy-orm": patch
---

The tenant admin batches take `authz.admin.maxBatch` from the authz schema default instead of a code default of their own; nothing changes for an application.
