---
"@spinajs/tenancy-orm": minor
---

`TenantPlacementDriver` and `placementDriverOf()` are removed, and with them the two engine packages that implemented the port for PostgreSQL and PGlite. Schema mode needs only the ORM driver package of the database (`@spinajs/orm-postgres`, or `@spinajs/orm-pglite` with `Options.Shared`): the driver answers `schemas()` and `optionsForSchemas()` itself. Another database serves schema mode once its `OrmDriver` implements those two methods.
