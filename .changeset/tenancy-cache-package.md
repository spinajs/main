---
"@spinajs/tenancy-cache": minor
---

New package `@spinajs/tenancy-cache`: importing it puts the tenant of the current scope into every key of `@spinajs/cache`. `TenantCacheScope` answers `['tenant:<id>']` inside a tenant, `null` (nothing is cached) across all tenants or when the scope cannot be read, and no segment without a scope, where every call without a scope shares one space that no tenant reads.
