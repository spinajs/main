---
"@spinajs/authz": minor
"@spinajs/users": patch
"@spinajs/users-http": patch
"@spinajs/teams": patch
"@spinajs/tenancy-orm": patch
---

New `AuthzAdmin.executeOrThrow(actor, commands, opts)`: runs `execute` and throws the first failed result as `AuthzAdminFailure` with its `code`, `message` and `field`, else returns the results. It is a concrete method, so existing `AuthzAdmin` subclasses keep compiling. `@spinajs/users`, `@spinajs/users-http`, `@spinajs/teams` and `@spinajs/tenancy-orm` run their role and membership batches through it instead of their own copies; their errors are unchanged.
