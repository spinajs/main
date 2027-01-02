---
"@spinajs/authz-orm": patch
---

`selectCount()` and other aggregate selects work on PostgreSQL under `.withAccess()`, `.withFields()` and, on a route with `fields: 'filter-rows'`, `.accessible()`. They no longer get the per-row columns of these marks, which the server refused next to an aggregate. A select grouped by the primary key keeps them.
