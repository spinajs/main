---
"@spinajs/privacy": minor
---

Retention of tenant models. The subpath `@spinajs/privacy/tenancy/scheduler` declares the daily schedule `privacy.retention.tenants` (`PrivacyTenantRetentionTask`, `tenancy: 'each'`), which runs `applyRetention({ scope: 'tenant' })` once inside each active tenant. It imports `@spinajs/privacy/tenancy`, so tenant models are told apart whenever the task is declared.
