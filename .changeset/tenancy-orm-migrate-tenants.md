---
"@spinajs/tenancy-orm": minor
---

`migrate-up --tenant <id>` and `--all-tenants <reason>` migrate the tenant schemas (`TenantPlacementMigrations`, `tenancy.migrations.concurrency`); `DefaultTenantLifecycle.resolveMigration()` records the outcome of a failed tenant migration. A tenant connection opens only on a schema marked for the tenant's row, never for a deleting tenant, and never on a schema that holds a copy of a shared table; `tenancy.migrations.onPending` (`'reject'` by default) also refuses a tenant whose schema misses a migration. Every process the tenant change bus reaches closes the connections of a tenant that was suspended, deleted or moved to another schema.
