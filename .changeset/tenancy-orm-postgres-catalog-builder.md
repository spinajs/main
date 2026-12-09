---
"@spinajs/tenancy-orm-postgres": patch
---

`PostgresTenantPlacement` reads `pg_namespace` and `pg_class` through the query builder of the base connection instead of raw `sql` fragments; the tables of a schema still come from one statement.
