---
"@spinajs/privacy": minor
---

Erasure checks itself: after each step, inside its transaction and the capture read scope, the step's rows are read again and a row a filter kept from the write fails the step with `ErasureFailed`. `erase(subject, { dryRun: true })` applies the refusals and collects the keys, then reports the counts without writing or telling listeners. The subpath `@spinajs/privacy/tenancy` registers `TenantPersonalDataScope`, which reads tenancy-orm's tenant models and the tenant scope of `@spinajs/tenancy`.
