---
"@spinajs/orm": patch
---

`Model.populate(relation, owner).withRecursive(...)` of a belongs-to or many-to-many target no longer walks soft-deleted or archived rows. The target select runs `groupWhere()` before its key condition, `groupWhere()` moved the soft-delete and archive filters into its group, and the recursive member of the CTE keeps only top-level ones, so every level below the anchor read deleted and archived rows. `groupWhere()` now leaves the ORM's own conditions (statements marked `Scope`) beside the group; they compile ANDed either way. Two calls change with it: an `orWhere(x)` after `groupWhere()` no longer reads soft-deleted or archived rows matching `x`, and `withDeleted()` / `withArchived()` after `groupWhere()` remove the filter again.
