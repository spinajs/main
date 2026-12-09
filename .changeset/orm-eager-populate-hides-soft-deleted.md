---
"@spinajs/orm": major
---

An eager `populate()` of a `@SoftDelete` or `@Archived` model hides soft-deleted and archived related rows, for has-many, belongs-to, many-to-many and `@Recursive()` relations, as a lazy has-many or belongs-to `populate()` and the static `Model.populate()` already did; a lazy many-to-many `populate()` now hides them too. A belongs-to populate puts the filter in its join's `ON`, so an owner whose parent is deleted is still returned with the relation empty, and a dotted `where('Parent.Name', ...)` / `orderBy('Parent.Name')` no longer matches such an owner or sorts it as `NULL`. `withDeleted()` / `withArchived()` in the populate callback load them again. An eager many-to-many still ignores the junction model's own `@SoftDelete()` / `@Archived()`.
