---
"@spinajs/authz-rbac": minor
---

`applyRbacAssignmentRls(args, where, row)` is exported, next to `applyRbacAssignment`. A `PlanTermCompiler` that replaces `RbacAssignmentTerm` can delegate its `applyRls` to it, so `authz:rls` still builds the RBAC policies instead of reporting AUTHZ020 for every RBAC permission. The custom-implementation example in the list filter term docs now extends `RbacAssignmentTerm` and overrides only `apply`, so it keeps `atoms`, `cacheTags` and `applyRls`.
