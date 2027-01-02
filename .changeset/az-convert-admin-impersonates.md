---
"@spinajs/authz-convert": patch
---

The converter warns that the 3.0 `admin` role of `@spinajs/users` holds `user:impersonate` (finding `admin-impersonates`), unless your 2.x `admin` was granted it. Set `authz.rbac.roles.admin.revoke: ['user:impersonate']` to keep the 2.x rights. It no longer reports `package-extends` for a role whose `$extend` in the same layer already names the role the 2.x package extended. Exit codes do not change.
