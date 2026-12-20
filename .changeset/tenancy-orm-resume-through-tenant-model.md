---
"@spinajs/tenancy-orm": patch
---

A suspension, a resume and an activation write the tenant row through the model class registered under `TENANT_MODEL`, as every other write does since that token arrived; the merge of the resume refusal had put them back on `TenantModel`.
