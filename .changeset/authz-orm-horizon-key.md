---
"@spinajs/authz-orm": patch
---

`HorizonRecord` (`authz_change_log_horizon`) declares both columns of the table's primary key, `kind` and `resource_type`. Before, its key was `kind` alone, so `update()` and `destroy()` of one row reached every row of that kind.
