---
"@spinajs/users": minor
"@spinajs/users-http": patch
---

New `User.globalRoles()`: the roles assigned to the user itself at GLOBAL now, each once, read from the authz-rbac `AssignmentStore` on every call. `PATCH /users/:uuid` reads the current roles through it, so without a registered `AssignmentStore` a role change now fails with the `AuthzConfigError` of `@spinajs/users` instead of a DI resolve error.
