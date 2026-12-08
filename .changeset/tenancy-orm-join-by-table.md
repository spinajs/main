---
"@spinajs/tenancy-orm": minor
---

Inside a tenant scope, a join that names a tenant table by name only (`leftJoin({ joinTable: 'invoice', ... })`), from a model's select or a select without a model, is confined through its `ON` by the tenant column of the model that maps the table, instead of being refused. A right, full or cross join of a tenant table stays refused, and a join of a name a database may take for a tenant table (`'"invoice"'`, `'dbo.invoice'`) is refused with `InvalidOperation`.
