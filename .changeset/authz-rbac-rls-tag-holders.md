---
"@spinajs/authz-rbac": patch
---

Row level security policies of `authz:rls` read a `requiresTag` where checks read it: on the granting assignment, or on a live assignment of the principal on the row's path (the row, its bare type, an ancestor, `$global`) that names a permit role where that role may be held. A policy generated before read the tag only on the granting assignment or at `$global` and the bare type, whatever the role there: it admitted rows `check()` denies when the tag sat on a deny role's assignment, and hid rows when another assignment above the row carried the tag. `RbacAssignmentPlanArgs.tagHolders` is new and carries the roles. Generate the policies again with `spinajs authz:rls`.
