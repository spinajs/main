---
"@spinajs/tenancy-orm": minor
"@spinajs/tenancy-orm-postgres": patch
"@spinajs/tenancy-orm-pglite": patch
---

Schema mode asks the ORM driver of the base connection whether a tenant's schema exists and which tables it holds (`OrmDriver.schemaExists(schema)`, `OrmDriver.tablesIn(schema)`), instead of the placement driver. Breaking: `TenantPlacementDriver` loses `schemaExists(base, schema)` and `tablesIn(base, schema)`; a placement driver keeps `supports`, `sharedSchemas` and `withSchemas`. The column read of the schema-mode models lists the tables of a schema once per connection instead of reading each table's columns to find it: a placed table in any shared schema of its connection still fails the read, and so does a placed table missing from the tenant's schema, with the same messages. `PostgresTenantPlacement` (and so `PgliteTenantPlacement`) loses its public `schemaExists(base, schema)` and `tablesIn(base, schema)` too and no longer reads `pg_namespace` and `pg_class` itself.
