---
"@spinajs/tenancy-orm-pglite": minor
---

New package `@spinajs/tenancy-orm-pglite`: importing it registers `PgliteTenantPlacement`, the `TenantPlacementDriver` of PGlite for the schema mode of `@spinajs/tenancy-orm`. It extends the PostgreSQL driver of `@spinajs/tenancy-orm-postgres` and refuses a base connection without `Options.Shared` (`NotSupported`, TEN006).
