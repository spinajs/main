---
"@spinajs/orm": patch
---

`setAlias()` now re-aliases the conditions of where groups and `selectCondition()` columns; they kept the alias the query had when they were added, so a query re-aliased after them (`from(table, 'c')` then `setAlias('x')`, also on a clone) failed at the server with `no such column: c.<column>`, and `whereBetween(...).groupWhere().populate(<belongs-to>)` failed with `ambiguous column name`.
