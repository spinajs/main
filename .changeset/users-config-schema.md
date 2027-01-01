---
"@spinajs/users": patch
---

`users.email`, `users.user` and `users.registration` are validated and defaulted by a configuration schema at boot; the code no longer re-checks `authz.impersonation.protectedRoles`, `authz.principals.roleSwitch.requirePassword`, `authz.credentials.permission` or mail templates at runtime, and `DEFAULT_IMPERSONATION_PERMISSION` and `DEFAULT_PROTECTED_ROLES` are no longer exported.
