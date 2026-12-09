---
"@spinajs/tenancy": minor
---

`@spinajs/tenancy/queue`: `TenantInitiatorQueueHook` fails a job with `runAs: 'initiator'` for good (`tenant_forbidden`) when its initiator may no longer enter the job's tenant.
