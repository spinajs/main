---
"@spinajs/tenancy-orm": patch
---

The final pass of a tenant's deletion (`rows:verify`, `parts:verify`) runs every data part again before it deletes the rows written after their step, so a part that reads the rows (the authz part forgets the grants at their keys) still reads them. A part without a sweep of its own is now purged four times in a deletion instead of twice.
