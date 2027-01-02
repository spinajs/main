---
"@spinajs/authz": patch
---

`new Authorizer({ config })` no longer checks the type and range of `modelTimeoutMs`, `cacheTtlSeconds`, `explain` and `auditDenials` at run time: TypeScript gives their types, and the schema of the `authz` configuration section still checks the values of an application. A wrong `maxDelegation`, `companions` or `neverRead` is refused as before.
