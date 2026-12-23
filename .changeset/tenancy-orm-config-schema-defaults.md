---
"@spinajs/tenancy-orm": patch
---

The `tenancy.orm`, `tenancy.lifecycle` and `tenancy.migrations` schemas and the shipped `tenancy-orm` config file now hold their defaults; `TENANCY_ORM_DEFAULTS`, `TENANCY_LIFECYCLE_DEFAULTS` and `TENANCY_MIGRATIONS_DEFAULTS` are removed, read the keys from `Configuration` instead.
