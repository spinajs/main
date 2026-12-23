---
"@spinajs/authz-rbac": patch
---

The `authz.rbac` and `authz.token` defaults (store names, roles, ladders, rules, `setsWithin`, `defaultRoles`) are declared in the configuration schema and shipped in `lib/config/authz-rbac.js`, the `authz.admin.guard.keepHolders` default is shipped in `lib/config/admin.js`, and their shape is checked only by the schema at boot; `readMaxSetDepth` is removed. A `null` `authz.rbac.cache.assignmentsTtlSeconds` is refused at boot instead of being coerced to `0`, which turned the assignment cache off.
