---
"@spinajs/orm": major
---

`where(RawQuery.create(sql))` with an empty or whitespace-only `sql` throws `InvalidArgument` in every query. It counted as a condition but compiled to none, so a delete removed every row of the table, in tenancy row mode an update or a delete changed every row of the tenant, and a sub-select or a select read every row.
