---
"@spinajs/authz-orm": patch
---

A single-object check of an `owner`, `self` or `@Relation` grant now holds for the principal's `companions` too, as `.accessible()` lists and row level security already matched them. Before, a row whose column held a companion was listed by `.accessible()` but denied by `check()` / `can()` on the same row.
