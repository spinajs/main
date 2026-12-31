---
"@spinajs/authz-rbac": patch
---

The admin guard switches, `authz.token.*`, `authz.rbac.stores`, `authz.rbac.cache`, `anonymousRoles` and `serviceRoles` take their defaults from the configuration schema only. `guardSwitches()` still refuses a missing section.
