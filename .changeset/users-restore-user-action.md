---
"@spinajs/users": minor
"@spinajs/users-http": minor
---

New `restoreUser(identifier, actor = SYSTEM)` clears `DeletedAt` of a soft-deleted user through its own action `users.restore` (input `UsersDisableInput`, output `UserView`) and emits the new `UserRestored` event, routed to `rbac-user-empty-queue` like `UserDeleted`. `IsActive` stays as it was, and the sessions and tokens the deletion ended stay ended; a user that is not deleted is refused with `InvalidArgument`. `PATCH /users/:uuid/restore` calls it instead of `updateUser()`, so restoring no longer runs the `users.update` hooks, and the route now refuses a caller that is not a signed-in user with 403. An application hook on `users.update` that also judged restoring must subscribe to `users.restore`. `User.DeletedAt` is typed `DateTime | null`.
