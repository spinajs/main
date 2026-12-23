---
"@spinajs/authz-abac": patch
---

A model with a name of its own (`new AbacModel({ name: 'billing' })`) now gets its section `authz.billing` checked and defaulted by the schema, as `authz.abac` is: a bad value fails the boot with `InvalidConfiguration`, and a name whose section another schema covers (`fields`, `admin`, `rbac`) is refused. `storesFromConfig` no longer takes the model name.
