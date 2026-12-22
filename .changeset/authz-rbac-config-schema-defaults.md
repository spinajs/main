---
"@spinajs/authz-rbac": patch
---

The `authz.rbac`, `authz.token` and `authz.admin.guard.keepHolders` defaults (store names, roles, ladders, rules, `setsWithin`, `defaultRoles`, `keepHolders`) are declared in the configuration schema and shipped in `lib/config/authz-rbac.js`, and their shape is checked only by the schema at boot; `readMaxSetDepth` is removed.
