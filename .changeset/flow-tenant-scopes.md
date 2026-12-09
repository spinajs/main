---
"@spinajs/compiler": minor
"@spinajs/tenancy": patch
"@spinajs/tenancy-orm": patch
---

The flow pass of `spinajs build` knows tenant scopes: what a callback of `runInTenant()` or `forEachTenant()` reaches runs in one tenant, and a statement with `.acrossTenants(reason)` or inside `runAcrossTenants()` runs across tenants; both of the latter are recorded as escapes. `@spinajs/tenancy` and `@spinajs/tenancy-orm` mark those declarations with `@spinajs tenant-run` and `@spinajs tenant-scope` (`docs/compiler/markers.md`).
