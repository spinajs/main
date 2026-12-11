---
"@spinajs/tenancy-orm": minor
---

The columns of schema-mode models are read from a tenant schema, once per process: when the first tenant connection opens, or at boot from the first active tenant with a placement. A select waits for the read; an insert or update built before it is refused once (`InvalidOperation`, run it again). `refreshPlacedColumns(schema)` reads them again after a tenant migration; `placedModels()` and `warmPlacedColumns()` are exported. A placed table that also exists in the shared schema fails the read; a tenant schema that lacks one fails each time its connection opens. A refresh keeps the columns known while it reads and when it fails. `TenantQueryContext.across` is optional and gains `columnsPending`.
