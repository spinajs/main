---
"@spinajs/orm": patch
---

`groupWhere()` leaves a statement marked `RowFilter` beside the group again, next to the soft-delete and archive filters, so the recursive member of a CTE still keeps a middleware's row filter after `groupWhere()`. A merge had kept only the soft-delete and archive filters.
