---
"@spinajs/orm": major
---

`where(RawQuery.create(sql))` with an empty or whitespace-only `sql` in an update or a delete throws `InvalidArgument`. It counted as a condition but compiled to none, so a delete removed every row of the table, and in tenancy row mode an update or a delete changed every row of the tenant. A select still drops it.
