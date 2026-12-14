---
'@spinajs/orm': patch
---

An eager many-to-many `populate()` applies the junction model's own `@SoftDelete()` / `@Archived()`, as the lazy `owner.Tags.populate()` and the static `Model.populate()` already did: a soft-deleted or archived link no longer connects its target. `withDeleted()` / `withArchived()` in the populate callback do not remove the junction's filter.
