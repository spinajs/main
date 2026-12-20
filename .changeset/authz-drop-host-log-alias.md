---
"@spinajs/authz": major
"@spinajs/authz-queue": major
"@spinajs/authz-rbac": major
---

The deprecated `HostLog` type is removed: use `AuthzLog`, or `Pick<AuthzLog, ...>` of the methods you call. The protected `Log` of the authz-queue initiator hook and `log` of `DefaultAdminGuard` are now `Pick<AuthzLog, 'warn'>`.
