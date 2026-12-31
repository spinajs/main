---
"@spinajs/authz-orm": patch
---

The `authz.orm`, `authz.changelog` and `authz.verify` defaults come from their schemas only, and the configuration refuses a `null` `authz.orm.requireHistory` at boot instead of every resource write refusing it; `ACCESS_FIELD` is no longer exported.
