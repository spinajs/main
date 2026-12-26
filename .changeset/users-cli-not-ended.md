---
'@spinajs/users': patch
---

`ban()`, `deactivate()` and `deleteUser()`, and the `rbac:user-*` commands over them, log a warning when `@spinajs/authn-session` or `@spinajs/authn-token` is installed but not imported in the process, so the sessions or tokens of the account were not ended.
