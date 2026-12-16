---
'@spinajs/orm': minor
'@spinajs/orm-postgres': minor
'@spinajs/tenancy-orm': patch
---

`OrmDriver.schemaNameRefusal(schema)` says why a name cannot be a schema of its own on the database, through the new abstract `SchemaOperations.nameRefusal()`. PostgreSQL and PGlite accept only `a-z`, `0-9` and `_`, not starting with a digit, of at most 63 bytes, and refuse `pg_*`, `public` and `information_schema`; a reserved word such as `user` passes, as every statement quotes the schema name. `@spinajs/tenancy-orm` checks a tenant schema name with the driver of every schema-mode connection instead of holding these rules; a connection whose driver has no schema operations refuses the name with `TEN006`.
