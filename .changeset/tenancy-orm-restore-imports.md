---
'@spinajs/tenancy-orm': patch
---

`@spinajs/tenancy-orm` compiles again. The merge of `v4` into #1672 kept one side of an import conflict in `middleware.ts` and lost the imports of `refuseModellessJoins()`, `refuseTenantColumnSpelling()` and `refuseTenantTableSpelling()` (from #1703) and `verbOf()`. They are restored as #1703 wrote them; statements without a model on a tenant table are confined and refused as #1703 shipped.
