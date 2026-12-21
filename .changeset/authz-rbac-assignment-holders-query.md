---
"@spinajs/authz-rbac": minor
"@spinajs/users": patch
"@spinajs/users-http": patch
---

New `assignmentHoldersQuery(driver, { subjectType, roles, scope, at })` in `@spinajs/authz-rbac`: `AssignmentStore.holders()` as a subquery on the given driver, for `whereIn(...)` inside a paged query. `globalRoleHoldersQuery()` of `@spinajs/users` calls it instead of building the query on `authz_assignment` itself. The `Role` filter of the users-http admin list now counts an assignment with an unreadable `expires_at` as held, as `User.globalRoles()` and `holders()` do.
