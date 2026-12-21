---
"@spinajs/users-http": patch
---

`PATCH /users/:uuid` no longer takes away a role the caller could not grant: it answers `403` (`may not take away <role>`). Before, any holder of `authz:assignments.manage` could remove an app's top role from an account, unless the role was on a ladder, and then ban or delete the account.

An administrator role that cannot grant users' `user` role can no longer take it away either: give it `user:read`, `user:update` and `user.metadata:*`.
