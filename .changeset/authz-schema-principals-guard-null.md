---
"@spinajs/authz": patch
---

`authz.principals.anonymous.enabled` (`true`) and `authz.principals.companions` (`'allow'`) now default in the schema, a `null` guard switch under `authz.admin.guard` is refused at boot instead of being kept, and the package ships its defaults in `lib/config/authz.js`.
