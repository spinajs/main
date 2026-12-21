---
"@spinajs/tenancy-orm": patch
---

The lifecycle record of a tenant is written through the tenant model (`TENANT_MODEL`, or the subclass registered under it) instead of a raw statement on the tenancy connection. Write observers, bulk update hooks and the history of that model now see each lifecycle step, and `updated_at` moves with it.
