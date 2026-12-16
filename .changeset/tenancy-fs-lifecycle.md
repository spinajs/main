---
"@spinajs/tenancy": minor
"@spinajs/tenancy-orm": patch
---

`@spinajs/tenancy/fs`: `FsTenantExportStore` writes tenant exports to a file provider and refuses a path that holds anything; `TenantFilesPart` puts a tenant's files, through every tenant provider, into its export and removes them when the tenant is deleted. `@spinajs/tenancy-orm`: an export without a store names the import that registers one.
