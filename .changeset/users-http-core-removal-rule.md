---
"@spinajs/users-http": patch
---

`PATCH /users/:uuid` leaves the check of the removed roles to `AuthzAdmin`. The refusal is still `403`; its message is now the admin guard's (`may not revoke "<role>"`). Two removals are allowed again: an administrator may give up an own role, and may take a ladder role from an account of its own rank when that role has a permission with a condition (such as `requiresTag`), which it could not grant.
