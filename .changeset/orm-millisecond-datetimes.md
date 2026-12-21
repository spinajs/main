---
"@spinajs/orm": minor
"@spinajs/orm-sqlite": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mysql": patch
"@spinajs/authz-orm": patch
"@spinajs/authz-replay": patch
---

A driver declares whether the datetime columns the ORM creates keep milliseconds with `ISupportedFeature.millisecondDateTimes`. SQLite, MySQL and PostgreSQL set it, and PGlite inherits it from PostgreSQL; SQL Server leaves it unset. `changeLogPrecisionMs()` of `@spinajs/authz-orm` and the replay precision of `@spinajs/authz-replay` read this flag instead of comparing driver names, so change log instants on PGlite, or on a driver subclass registered under its own name, now count as exact to 1 ms instead of 1 s.
