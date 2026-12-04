---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm`: the package configuration sets `authz.rbac.setsWithin: ['tenant']`, so a subject set of a tenant is granted roles only inside that tenant, and `authz:verify` proves `isolated('tenant')`.
