---
"@spinajs/authz-orm": patch
---

`.withFields()` and `fields: 'filter-rows'` decide the field set per row for a principal whose role grants every row, for example one at `$global`. The rows are still checked in one `checkAll()` call.
