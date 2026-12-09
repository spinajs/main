---
"@spinajs/orm-sql": major
---

A recursive CTE query (`withRecursive()`) on a `@SoftDelete` or `@Archived` model keeps the soft-delete or archive filter in its recursive member: soft-deleted or archived rows below the anchor, and the rows under them, are no longer returned. The caller's where still applies to the anchor only. `withDeleted()` / `withArchived()` walk every row.
