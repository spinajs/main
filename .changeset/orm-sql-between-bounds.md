---
"@spinajs/orm-sql": patch
---

`whereBetween()` and `where(column, 'between', ...)` now convert their bounds in one shared place. The SQL and the bound values stay the same.
