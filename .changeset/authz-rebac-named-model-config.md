---
"@spinajs/authz-rebac": patch
---

A model with a name of its own (`new RebacModel({ name: 'shares' })`) now gets its section `authz.shares` checked and defaulted by the schema, as `authz.rebac` is: a bad value fails the boot with `InvalidConfiguration`, and a name whose section another schema covers (`fields`, `admin`, `rbac`) is refused.
