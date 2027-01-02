---
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": minor
"@spinajs/authz-rebac": minor
"@spinajs/authz-cache": minor
---

The terms of an access list no longer name cache tags, because no cache keeps the rows of a filtered list. The lists themselves, the cached decisions and the changes that `MessageBusChangeBus` sends are as before.

**Breaking** for code written against an earlier build of these packages: `PlanTermCompiler.cacheTags()` of `@spinajs/authz-orm`, `listPlanCacheable()` of `RbacModel` and `RebacModel`, and `MessageBusCacheTags` of `@spinajs/authz-cache` are gone. Remove `cacheTags()` from your own term compilers. To cache your own per-user result, key it by the principal, which is what keeps users apart, and tag it for the whole lineage of the domain, so that a change of access drops it: see `docs/authz-cache/recipes/02-cache-per-user-results.md`.
