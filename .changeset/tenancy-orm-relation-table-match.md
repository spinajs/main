---
"@spinajs/tenancy-orm": patch
---

Inside a tenant, a join written with a `relation` to a tenant model and a `joinTable` but no `joinModel` is refused (`NotSupported`) when the join's table is not the table of the relation's model, instead of putting that model's tenant condition on another table.
