---
'@spinajs/orm': patch
'@spinajs/orm-postgres': patch
'@spinajs/tenancy-orm': patch
---

`SchemaDropResult` and tenancy-orm's `TenantSchemaDrop` give `busy` a variant of its own with an optional `hint`, which the driver writes: PostgreSQL answers `a session idle in a transaction shows in pg_stat_activity`. A tenant deletion stopped at a busy schema ends its message with that hint, and one stopped at a schema of another row prints the driver's statement that marks the schema, instead of tenancy writing PostgreSQL's words itself.
