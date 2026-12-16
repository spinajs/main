---
"@spinajs/tenancy-orm": patch
---

`DbTenantRegistry` resolves the `Orm` before its first query. `get`, `find` and `list` used `TenantModel` before anything had resolved the `Orm`, so `spinajs <command> --tenant <id>` over `tenancy.registry: 'DbTenantRegistry'` failed with "TenantModel.where(): the Orm has not installed the model methods" before the command ran.
