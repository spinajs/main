---
'@spinajs/orm': minor
'@spinajs/orm-postgres': minor
'@spinajs/tenancy-orm': patch
---

`OrmDriver.schemaNameRefusal(schema)` says why a name cannot be a schema of its own on the database, through the new abstract `SchemaOperations.nameRefusal()`. PostgreSQL and PGlite refuse a name that needs quoting or is over 63 bytes, `pg_*`, `public` and `information_schema`. `@spinajs/tenancy-orm` checks a tenant schema name with the driver of every schema-mode connection instead of holding these rules; a connection whose driver has no schema operations refuses the name with `TEN006`.
