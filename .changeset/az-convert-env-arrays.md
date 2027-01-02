---
"@spinajs/authz-convert": patch
---

The converter keeps `rbac.defaultRole` of an env file that differs from the common one: `authz-generated.<env>.ts` now sets `authz.rbac.defaultRoles`. The value was left out, so that env ran with the common role. The `env-array` item still asks a person to check it, and the exit code stays `2`.
