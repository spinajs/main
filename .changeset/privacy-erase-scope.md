---
"@spinajs/privacy": minor
---

Tenant scope for export and erasure: the `PersonalDataScope` port (`NoPersonalDataScope` by default) tells privacy which models are tenant models. A tenant-model subject is erased and exported inside its tenant only, a global subject with tenant rows across tenants only, and a tenant-model subject whose outward rows belong to a global model is not erased. With `@spinajs/tenancy-orm` present and no scope registered, both refuse. `ErasureReport.scope` records the scope, and `forgetAudit(report)` replays the `erased` listeners in that scope after an audit failure. `@spinajs/tenancy` and `@spinajs/tenancy-orm` are optional peers.
