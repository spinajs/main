---
"@spinajs/users": minor
"@spinajs/users-http": patch
---

New `globalRoleHoldersQuery(driver, roles)` in `@spinajs/users`: a subquery of the uuids of the users holding any of the roles as a live GLOBAL assignment, read from `authz_assignment` on the given driver, for `whereIn('Uuid', ...)`. The `Role` filter of the users-http admin list uses it instead of writing the query on the assignment table itself; its results do not change.
