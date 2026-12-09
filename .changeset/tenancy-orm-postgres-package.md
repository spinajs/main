---
"@spinajs/tenancy-orm-postgres": minor
---

New package `@spinajs/tenancy-orm-postgres`: importing it registers `PostgresTenantPlacement`, the `TenantPlacementDriver` of PostgreSQL for the schema mode of `@spinajs/tenancy-orm`. The shared schemas of a tenant connection are the base connection's `Options.Schema` (default `public`); a tenant's schema is checked in `pg_namespace` and its tables in `pg_class`.
