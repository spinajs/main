---
"@spinajs/users": minor
---

New query scopes `whereGlobalRole(roles)` and `whereNotGlobalRole(roles)` on the user model: the users holding any, or none, of the roles as a live GLOBAL assignment. `User.query().notDeleted().whereGlobalRole('admin')` replaces `whereIn('Uuid', globalRoleHoldersQuery(User.query().Driver, ['admin']))`.

The scopes of `UserQueryScopes` that add a condition (`whereUuid`, `whereEmail`, `whereLogin`, `whereUser`, `whereAnything`, `whereMetadata`, `notDeleted`, `isActiveUser`) are typed generic over the builder and return the type they are called on. They type-check on `User.update()`, `User.destroy()` and in where groups, and a custom user model keeps its own type and scopes after them: `AppUser.query().isActiveUser().inDepartment('sales')`. A subclass that overrides one of them with a fixed `this: ISelectQueryBuilder<User[]> & UserQueryScopes` has to take the same generic signature.
