---
"@spinajs/tenancy-orm": minor
---

Provisioning creates a tenant's schema (`SchemaTenantProvisioner`, PostgreSQL and PGlite), marked with the comment `spinajs:tenant:<id>:<token>` (a token only the tenant's row holds) so that no schema that is not this row's is ever adopted or migrated, refuses a shared table copied into it, and runs its `PerPlacement` migrations before the tenant is active; `migrate(id)` brings one tenant's schema up to date; `suspend()` closes the tenant's connections in this process; `tenantSchemaOf(id)`; `TenantDomainService.set()` changes a tenant's domains.
