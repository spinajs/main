---
"@spinajs/authz": minor
---

`accessPlan()` answers only what filters the list and until when it holds (`validUntil`). A request still plans a list once, and cached decisions are as before.

**Breaking** for code written against an earlier build of `@spinajs/authz`: `AccessPlan.cache` with its type `AccessPlanCache`, `AuthorizationModel.listPlanCacheable()` and `AuthzCacheTags` are gone, because no cache kept a plan. Remove `listPlanCacheable()` from your own models.
