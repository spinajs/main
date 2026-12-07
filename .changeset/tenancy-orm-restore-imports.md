---
'@spinajs/tenancy-orm': patch
---

`@spinajs/tenancy-orm` compiles again, and `TenantInsertHook` is registered again. The merge of `v4` into #1672 kept one side of three conflicts: `middleware.ts` lost the imports of `refuseModellessJoins()`, `refuseTenantColumnSpelling()` and `refuseTenantTableSpelling()` (from #1703) and `verbOf()`, and `index.ts` lost the export that loads `TenantInsertHook`, so an instance insert of a tenant model failed with the database's NOT NULL error instead of getting the scope's tenant or `TenantRequired`. Both are restored as #1703 and the tenant insert hook wrote them.
