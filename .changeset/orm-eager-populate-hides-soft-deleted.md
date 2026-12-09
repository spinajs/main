---
"@spinajs/orm": major
---

An eager `populate()` of a `@SoftDelete` or `@Archived` model hides soft-deleted and archived related rows, for has-many, belongs-to, many-to-many and `@Recursive()` relations, as a lazy `populate()` and the static `Model.populate()` already did. A belongs-to populate puts the filter in its join's `ON`, so an owner whose parent is deleted is still returned with the relation empty. `withDeleted()` / `withArchived()` in the populate callback load them again. `whereVisible(query, descriptor)` is exported: it adds a model's soft-delete and archive filters to a select, marked `Scope`.
