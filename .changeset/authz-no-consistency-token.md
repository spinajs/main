---
"@spinajs/authz": minor
"@spinajs/authz-rbac": minor
---

**Breaking** for code written against an earlier build of `@spinajs/authz`: the consistency token is removed. `DecisionRequest.consistency` (also as the `consistency` of a check), `AuthzAdminOptions.consistency`, the `consistency` of a command result, `consistencyToken()` and `tokenGeneration()` no longer exist. To read what a write has just changed, pass `fresh: true` to the check; `consistency: 'fresh'` in a permission's definition stays.

`AuthzAdminBackend.bumpVersion()` and the helper `bumpVersion()` of `@spinajs/authz-rbac` return `Promise<void>`; read the version with `readVersion(domain, tx)`. An admin batch or a store write of `@spinajs/authz-rbac` runs one `SELECT` less each time it bumps the version of its domain.
